'use strict';

import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Screenshot from 'resource:///org/gnome/shell/ui/screenshot.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as UserWidget from 'resource:///org/gnome/shell/ui/userWidget.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';

import {EndSessionPrompt} from './endSession.js';
import {THEMES} from './themes.js';

// freedesktop.org main categories: [id, label, icon]
const CATEGORIES = [
    ['AudioVideo', 'Sound & Video', 'applications-multimedia'],
    ['Development', 'Programming', 'applications-development'],
    ['Education', 'Education', 'applications-science'],
    ['Game', 'Games', 'applications-games'],
    ['Graphics', 'Graphics', 'applications-graphics'],
    ['Network', 'Internet', 'applications-internet'],
    ['Office', 'Office', 'applications-office'],
    ['Science', 'Science', 'applications-science'],
    ['Settings', 'Settings', 'preferences-desktop'],
    ['System', 'System Tools', 'applications-system'],
    ['Utility', 'Accessories', 'applications-accessories'],
];

const PLACES = [
    ['Home', null, 'user-home-symbolic'],
    ['Documents', GLib.UserDirectory.DIRECTORY_DOCUMENTS, 'folder-documents-symbolic'],
    ['Downloads', GLib.UserDirectory.DIRECTORY_DOWNLOAD, 'folder-download-symbolic'],
    ['Music', GLib.UserDirectory.DIRECTORY_MUSIC, 'folder-music-symbolic'],
    ['Pictures', GLib.UserDirectory.DIRECTORY_PICTURES, 'folder-pictures-symbolic'],
    ['Videos', GLib.UserDirectory.DIRECTORY_VIDEOS, 'folder-videos-symbolic'],
];

// [label, candidate desktop IDs (first installed wins), icon]
const SHORTCUTS = [
    ['Software', ['org.gnome.Software.desktop', 'snap-store_snap-store.desktop',
        'snap-store_ubuntu-software.desktop', 'io.github.kolunmi.Bazaar.desktop'],
    'system-software-install-symbolic'],
    ['Settings', ['org.gnome.Settings.desktop'], 'emblem-system-symbolic'],
    ['Tweaks', ['org.gnome.tweaks.desktop'], 'preferences-other-symbolic'],
    ['Terminal', ['org.gnome.Ptyxis.desktop', 'org.gnome.Terminal.desktop',
        'org.gnome.Console.desktop'], 'utilities-terminal-symbolic'],
];

const APP_ICON_SIZE = 24;
const PLACE_ICON_SIZE = 16;

// Taskbar pins are the GNOME favorites. AppFavorites' public add/remove
// show a "pinned to the dash" notification, so use the quiet versions when
// they exist.
export function pinToTaskbar(id, position = -1) {
    const favorites = AppFavorites.getAppFavorites();
    if (favorites._addFavorite)
        favorites._addFavorite(id, position);
    else
        favorites.addFavoriteAtPos(id, position);
}

export function unpinFromTaskbar(id) {
    const favorites = AppFavorites.getAppFavorites();
    if (favorites._removeFavorite)
        favorites._removeFavorite(id);
    else
        favorites.removeFavorite(id);
}

// Right-click menu for an app in the start menu.
class AppContextMenu extends PopupMenu.PopupMenu {
    constructor(sourceActor, app, arcMenu) {
        super(sourceActor, 0.1, St.Side.TOP);
        this.actor.add_style_class_name('arcnova-menu arcnova-context-menu');
        if (arcMenu._themeClass)
            this.actor.add_style_class_name(arcMenu._themeClass);
        Main.uiGroup.add_child(this.actor);
        this.actor.hide();

        const info = app.get_app_info();
        const settings = arcMenu._settings;
        const id = app.get_id();
        const launch = callback => () => {
            arcMenu.menu.close();
            callback();
        };
        // Pin changes rebuild the list this menu points at, so let it close first
        const later = callback => () => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            callback();
            return GLib.SOURCE_REMOVE;
        });

        this.addAction(app.get_n_windows() > 0 ? 'Show' : 'Open', launch(() => app.activate()));
        const actions = info?.list_actions() ?? [];
        // Many apps (Chrome, Firefox) ship their own "New Window" action
        const hasNewWindowAction = actions.some(action =>
            info.get_action_name(action).toLowerCase() === 'new window');
        if (app.can_open_new_window() && app.get_n_windows() > 0 && !hasNewWindowAction)
            this.addAction('New Window', launch(() => app.open_new_window(-1)));
        for (const action of actions) {
            this.addAction(info.get_action_name(action), launch(() =>
                app.launch_action(action, global.get_current_time(), -1)));
        }

        this.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const startPins = settings.get_strv('pinned-apps');
        if (startPins.includes(id)) {
            this.addAction('Unpin from Start', later(() =>
                settings.set_strv('pinned-apps', startPins.filter(pin => pin !== id))));
        } else {
            this.addAction('Pin to Start', later(() =>
                settings.set_strv('pinned-apps', [...startPins, id])));
        }
        if (AppFavorites.getAppFavorites().isFavorite(id))
            this.addAction('Unpin from Taskbar', later(() => unpinFromTaskbar(id)));
        else
            this.addAction('Pin to Taskbar', later(() => pinToTaskbar(id)));

        if (app.get_n_windows() > 0) {
            this.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this.addAction('Quit', launch(() => app.request_quit()));
        }
    }
}

export const ArcNovaButton = GObject.registerClass({
    GTypeName: 'ArcNovaButton',
}, class ArcNovaButton extends PanelMenu.Button {
    _init(settings, extension) {
        super._init(0.0, 'Arc Nova');
        this._settings = settings;
        this._extension = extension;
        this._appSystem = Shell.AppSystem.get_default();
        this._appFavorites = AppFavorites.getAppFavorites();
        this._systemActions = SystemActions.getDefault();
        this._appsCache = null;
        this._view = 'pinned';
        this._themeClass = null;
        this._menuMonitorIndex = -1;
        this._anchorAtBottom = false;

        // Invisible stand-in for the button when the menu is opened on a
        // monitor that has no button of its own
        this._monitorAnchor = new St.Widget({opacity: 0, reactive: false});
        Main.uiGroup.add_child(this._monitorAnchor);
        this._monitorAnchor.hide();

        this.menu.actor.add_style_class_name('arcnova-menu');
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open) {
                this._onMenuOpened();
            } else {
                this._contextMenu?.close();
                this._resetMenuSource();
            }
        });

        this._seedStartPins();
        this._buildButton();
        this._buildMenu();
        this._applyTheme();

        this._settings.connectObject(
            'changed::menu-button-icon', () => this._buildButton(),
            'changed::menu-button-label', () => this._buildButton(),
            'changed::show-button-label', () => this._buildButton(),
            'changed::menu-theme', () => this._applyTheme(),
            'changed::pinned-apps', () => this._refreshList(),
            'changed::show-favorites', () => this._refreshList(),
            'changed::show-system-actions', () => this._buildShortcuts(),
            this);
        this._appFavorites.connectObject('changed', () => this._refreshList(), this);
        this._appSystem.connectObject('installed-changed', () => {
            this._appsCache = null;
            this._refreshList();
            this._buildShortcuts();
        }, this);
    }

    // Start pins used to include the taskbar pins; the first time the two
    // are separate, copy the taskbar pins over so the menu doesn't empty.
    _seedStartPins() {
        if (this._settings.get_boolean('start-pins-seeded'))
            return;
        const ids = this._settings.get_strv('pinned-apps');
        for (const app of this._appFavorites.getFavorites()) {
            if (!ids.includes(app.get_id()))
                ids.push(app.get_id());
        }
        this._settings.set_strv('pinned-apps', ids);
        this._settings.set_boolean('start-pins-seeded', true);
    }

    setArrowSide(side) {
        this._anchorAtBottom = side === St.Side.BOTTOM;
        this.menu._boxPointer.updateArrowSide(side);
    }

    _applyTheme() {
        if (this._themeClass)
            this.menu.actor.remove_style_class_name(this._themeClass);
        const id = this._settings.get_string('menu-theme');
        const known = THEMES.some(theme => theme.id === id);
        this._themeClass = known && id !== 'default' ? `arcnova-theme-${id}` : null;
        if (this._themeClass)
            this.menu.actor.add_style_class_name(this._themeClass);
    }

    // Opens the menu on the monitor under the pointer, keeping the button's
    // horizontal offset within its own monitor.
    toggleOnPointerMonitor() {
        if (this.menu.isOpen) {
            this.menu.toggle();
            return;
        }

        const layout = Main.layoutManager;
        const targetIndex = global.display.get_current_monitor();
        const buttonIndex = layout.findIndexForActor(this);
        if (targetIndex !== buttonIndex && targetIndex >= 0) {
            // The anchor's transformed position is only updated on the next
            // relayout, so remember the monitor rather than look it up
            this._menuMonitorIndex = targetIndex;
            const target = layout.monitors[targetIndex];
            const buttonMonitor = layout.monitors[buttonIndex];
            const workArea = layout.getWorkAreaForMonitor(targetIndex);
            const [buttonX] = this.get_transformed_position();
            const width = Math.max(1, this.width);
            const offset = Math.clamp(buttonX - buttonMonitor.x, 0, target.width - width);
            const y = this._anchorAtBottom ? workArea.y + workArea.height - 1 : workArea.y;
            this._monitorAnchor.set_position(target.x + offset, y);
            this._monitorAnchor.set_size(width, 1);
            this._monitorAnchor.show();
            this.menu.sourceActor = this._monitorAnchor;
        }
        this.menu.toggle();
    }

    _resetMenuSource() {
        this._menuMonitorIndex = -1;
        this.menu.sourceActor = this;
        this._monitorAnchor.hide();
    }

    // Replaces PanelMenu.Button's version, which always sizes the menu for the
    // primary monitor even when it is shown on another one.
    _onOpenStateChanged(menu, open) {
        if (!open) {
            this.remove_style_pseudo_class('active');
            return;
        }
        this.add_style_pseudo_class('active');

        const monitorIndex = this._menuMonitorIndex >= 0
            ? this._menuMonitorIndex
            : Main.layoutManager.findIndexForActor(this);
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const verticalMargins = this.menu.actor.margin_top + this.menu.actor.margin_bottom;
        const maxHeight = Math.round((workArea.height - verticalMargins) / scaleFactor);
        this.menu.actor.style = `max-height: ${maxHeight}px;`;
    }

    _onMenuOpened() {
        this._searchEntry.set_text('');
        this._setView('pinned');
        this._updateUser();
        // The popup manager focuses the menu itself after this handler
        // runs, so move focus to the search box once it is done
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            if (this.menu.isOpen && !this._contextMenu?.isOpen)
                this._searchEntry.grab_key_focus();
            return GLib.SOURCE_REMOVE;
        });
    }

    _buildButton() {
        if (this._buttonBox) {
            this.remove_child(this._buttonBox);
            this._buttonBox.destroy();
        }

        this._buttonBox = new St.BoxLayout({
            style_class: 'panel-status-menu-box arcnova-button-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._buttonBox.add_child(new St.Icon({
            gicon: this._iconToGIcon(this._settings.get_string('menu-button-icon')),
            style_class: 'system-status-icon arcnova-button-icon',
        }));

        if (this._settings.get_boolean('show-button-label')) {
            this._buttonBox.add_child(new St.Label({
                text: this._settings.get_string('menu-button-label'),
                y_align: Clutter.ActorAlign.CENTER,
            }));
        }
        this.add_child(this._buttonBox);
    }

    _iconToGIcon(iconName) {
        const iconNames = new Set([
            'arc-menu-symbolic',
            'arcmenu-logo-symbolic',
            'arcmenu-logo-alt-symbolic',
            'arc-menu-alt-symbolic',
            'arc-menu-old-symbolic',
        ]);
        const iconFile = Gio.File.new_for_path(`${this._extension.path}/media/icons/${iconName}.svg`);
        if (iconNames.has(iconName) && iconFile.query_exists(null))
            return Gio.FileIcon.new(iconFile);
        return Gio.icon_new_for_string(iconName);
    }

    // Two columns, as in ArcMenu's classic layout: apps, "All Programs" and
    // search on the left; user, places, shortcuts and power on the right.
    _buildMenu() {
        const mainBox = new St.BoxLayout({style_class: 'arcnova-main'});
        this.menu.box.add_child(mainBox);

        const left = new St.BoxLayout({
            style_class: 'arcnova-left',
            orientation: Clutter.Orientation.VERTICAL,
            y_expand: true,
        });
        mainBox.add_child(left);

        this._listBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scrollView = new St.ScrollView({
            style_class: 'vfade arcnova-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
            child: this._listBox,
        });
        left.add_child(this._scrollView);
        left.add_child(this._separator());

        this._viewButton = this._makeItem({
            iconName: 'go-next-symbolic',
            iconSize: PLACE_ICON_SIZE,
            label: 'All Programs',
            onActivate: () => this._setView(this._view === 'pinned' ? 'categories'
                : this._view === 'categories' ? 'pinned' : 'categories'),
            keepOpen: true,
        });
        left.add_child(this._viewButton);

        this._searchEntry = new St.Entry({
            style_class: 'arcnova-search-entry',
            hint_text: 'Type to search…',
            can_focus: true,
            x_expand: true,
            primary_icon: new St.Icon({
                icon_name: 'edit-find-symbolic',
                icon_size: PLACE_ICON_SIZE,
            }),
        });
        this._searchEntry.clutter_text.connect('text-changed', () => this._refreshList());
        // Enter opens the highlighted result; Up/Down move the highlight
        // while typing carries on in the search box
        this._searchEntry.clutter_text.connect('activate', () => {
            const item = this._selectedResult ?? this._results()[0];
            item?._activate(1);
        });
        this._searchEntry.clutter_text.connect('key-press-event', (_text, event) => {
            const step = {[Clutter.KEY_Down]: 1, [Clutter.KEY_Up]: -1}[event.get_key_symbol()];
            if (!step || !this._selectedResult)
                return Clutter.EVENT_PROPAGATE;
            const results = this._results();
            const index = results.indexOf(this._selectedResult);
            this._selectResult(results[Math.clamp(index + step, 0, results.length - 1)]);
            return Clutter.EVENT_STOP;
        });
        left.add_child(this._searchEntry);

        const right = new St.BoxLayout({
            style_class: 'arcnova-right',
            orientation: Clutter.Orientation.VERTICAL,
            y_expand: true,
        });
        mainBox.add_child(right);

        this._buildUserItem(right);
        right.add_child(this._separator());
        for (const [label, dir, iconName] of PLACES) {
            const path = dir === null ? GLib.get_home_dir() : GLib.get_user_special_dir(dir);
            if (!path || (dir !== null && path === GLib.get_home_dir()))
                continue;
            right.add_child(this._makeItem({
                iconName,
                iconSize: PLACE_ICON_SIZE,
                label,
                onActivate: () => this._openPath(path),
            }));
        }

        this._shortcutsBox = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        right.add_child(this._shortcutsBox);
        this._buildShortcuts();

        right.add_child(new St.Widget({y_expand: true}));

        const powerBox = new St.BoxLayout({
            style_class: 'arcnova-power-box',
            x_align: Clutter.ActorAlign.CENTER,
        });
        for (const [name, iconName, action] of [
            ['Log Out', 'system-log-out-symbolic', () => new EndSessionPrompt('logout').open()],
            ['Lock', 'system-lock-screen-symbolic', () => this._systemActions.activateLockScreen()],
            ['Power Off', 'system-shutdown-symbolic', () => new EndSessionPrompt('power-off').open()],
        ]) {
            const button = new St.Button({
                style_class: 'arcnova-power-button',
                can_focus: true,
                track_hover: true,
                accessible_name: name,
                child: new St.Icon({icon_name: iconName, icon_size: PLACE_ICON_SIZE}),
            });
            // Close without animation and act once the menu has let go of
            // the keyboard and pointer, so the dialog can take them
            button.connect('clicked', () => {
                this.menu.close(BoxPointer.PopupAnimation.NONE);
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    action();
                    return GLib.SOURCE_REMOVE;
                });
            });
            powerBox.add_child(button);
        }
        right.add_child(powerBox);
    }

    _buildUserItem(parent) {
        this._user = AccountsService.UserManager.get_default().get_user(GLib.get_user_name());
        this._avatar = new UserWidget.Avatar(this._user, {iconSize: APP_ICON_SIZE});
        this._userLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        const box = new St.BoxLayout({
            style_class: 'arcnova-item-box',
            x_align: Clutter.ActorAlign.START,
            x_expand: true,
        });
        box.add_child(this._avatar);
        box.add_child(this._userLabel);
        const item = new St.Button({
            style_class: 'popup-menu-item arcnova-item arcnova-user',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            child: box,
        });
        item.connect('clicked', () => {
            this.menu.close();
            Util.trySpawn(['gnome-control-center', 'users']);
        });
        parent.add_child(item);
        this._user.connectObject(
            'notify::is-loaded', () => this._updateUser(),
            'changed', () => this._updateUser(), this);
        this._updateUser();
    }

    _updateUser() {
        this._userLabel.text = (this._user.is_loaded && this._user.get_real_name()) ||
            GLib.get_real_name() || GLib.get_user_name();
        this._avatar.update();
    }

    _buildShortcuts() {
        this._shortcutsBox.destroy_all_children();
        if (!this._settings.get_boolean('show-system-actions'))
            return;

        this._shortcutsBox.add_child(this._separator());
        for (const [label, ids, iconName] of SHORTCUTS) {
            if (!ids.some(id => this._appSystem.lookup_app(id)))
                continue;
            this._shortcutsBox.add_child(this._makeItem({
                iconName,
                iconSize: PLACE_ICON_SIZE,
                label,
                onActivate: () => this._launchFirst(ids),
            }));
        }
        this._shortcutsBox.add_child(this._makeItem({
            iconName: 'view-app-grid-symbolic',
            iconSize: PLACE_ICON_SIZE,
            label: 'Activities Overview',
            onActivate: () => Main.overview.show(),
        }));
        this._shortcutsBox.add_child(this._makeItem({
            iconName: 'preferences-system-symbolic',
            iconSize: PLACE_ICON_SIZE,
            label: 'Arc Nova Settings',
            onActivate: () => this._extension.openPreferences(),
        }));
    }

    _separator() {
        return new St.Widget({style_class: 'arcnova-separator', x_expand: true});
    }

    // A menu row; onActivate receives the mouse button (1 for keyboard).
    _makeItem({iconName, gicon, iconSize, label, onActivate, keepOpen = false}) {
        const box = new St.BoxLayout({
            style_class: 'arcnova-item-box',
            x_align: Clutter.ActorAlign.START,
            x_expand: true,
        });
        // Apps whose .desktop file has no Icon= (e.g. console tools like
        // prerex) have a null gicon; assigning undefined to icon_name aborts
        // the whole shell, so fall back to the generic app icon
        const icon = new St.Icon({
            icon_size: iconSize,
            style_class: 'arcnova-item-icon',
            fallback_icon_name: 'application-x-executable',
        });
        if (gicon)
            icon.gicon = gicon;
        else
            icon.icon_name = iconName ?? 'application-x-executable';
        box.add_child(icon);
        const labelActor = new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER});
        box.add_child(labelActor);

        const item = new St.Button({
            style_class: 'popup-menu-item arcnova-item',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.THREE,
            child: box,
        });
        item._icon = icon;
        item._label = labelActor;
        item._activate = button => {
            if (!keepOpen && button === 1)
                this.menu.close();
            onActivate(button, item);
        };
        item.connect('clicked', (_item, button) => item._activate(button));
        item.connect('key-press-event', (_item, event) => {
            const key = event.get_key_symbol();
            const shift = event.get_state() & Clutter.ModifierType.SHIFT_MASK;
            if (key === Clutter.KEY_Menu || (shift && key === Clutter.KEY_F10)) {
                item._activate(3);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        item.connect('key-focus-in', () => this._ensureVisible(item));
        return item;
    }

    _ensureVisible(item) {
        if (!this._listBox.contains(item))
            return;
        const adjustment = this._scrollView.vadjustment;
        const box = item.get_allocation_box();
        if (box.y1 < adjustment.value)
            adjustment.value = box.y1;
        else if (box.y2 > adjustment.value + adjustment.page_size)
            adjustment.value = box.y2 - adjustment.page_size;
    }

    _setView(view) {
        this._view = view;
        const back = view !== 'pinned';
        this._viewButton._icon.icon_name = back ? 'go-previous-symbolic' : 'go-next-symbolic';
        this._viewButton._label.text = back ? 'Back' : 'All Programs';
        this._refreshList();
    }

    _results() {
        return this._listBox.get_children().filter(child => child._activate);
    }

    _selectResult(item) {
        this._selectedResult?.remove_style_pseudo_class('selected');
        this._selectedResult = item ?? null;
        if (item) {
            item.add_style_pseudo_class('selected');
            this._ensureVisible(item);
        }
    }

    _refreshList() {
        if (!this._listBox)
            return;
        this._selectedResult = null;
        this._listBox.destroy_all_children();
        this._scrollView.vadjustment.value = 0;

        const query = this._searchEntry.get_text().trim().toLowerCase();
        this._viewButton.visible = !query;
        if (query) {
            const maxResults = Math.max(1, this._settings.get_int('max-results'));
            const apps = this._searchApps(query).slice(0, maxResults);
            const actions = this._systemActions.getMatchingActions(query.split(/\s+/));
            if (apps.length || !actions.length)
                this._addApps(apps);
            this._addSystemActions(actions);
            // The best match is preselected, so typing then Enter opens it
            this._selectResult(this._results()[0]);
        } else if (this._view === 'pinned') {
            this._addApps(this._getPinnedApps());
        } else if (this._view === 'categories') {
            this._addCategories();
        } else {
            const id = this._view.slice('category:'.length);
            const apps = this._getApps();
            this._addApps(id === 'all' ? apps : apps.filter(app => this._appCategory(app) === id));
        }
    }

    _addApps(apps) {
        if (!apps.length) {
            this._listBox.add_child(new St.Label({
                text: 'No applications found',
                style_class: 'arcnova-empty',
            }));
            return;
        }
        for (const app of apps) {
            this._listBox.add_child(this._makeItem({
                gicon: app.get_icon(),
                iconSize: APP_ICON_SIZE,
                label: app.get_name(),
                onActivate: (button, item) => {
                    if (button === 3)
                        this._openContextMenu(item, app);
                    else
                        app.activate();
                },
            }));
        }
    }

    _addCategories() {
        const apps = this._getApps();
        const used = new Set(apps.map(app => this._appCategory(app)));
        const entries = [
            ['all', 'All Applications', 'view-app-grid-symbolic'],
            ...CATEGORIES.filter(([id]) => used.has(id)),
        ];
        if (used.has('Other'))
            entries.push(['Other', 'Other', 'applications-other']);

        for (const [id, label, iconName] of entries) {
            const item = this._makeItem({
                gicon: Gio.ThemedIcon.new_from_names([iconName, 'folder-symbolic']),
                iconSize: APP_ICON_SIZE,
                label,
                onActivate: () => this._setView(`category:${id}`),
                keepOpen: true,
            });
            this._listBox.add_child(item);
        }
    }

    _appCategory(app) {
        const categories = (app.get_app_info().get_categories() ?? '').split(';');
        return CATEGORIES.find(([id]) => categories.includes(id))?.[0] ?? 'Other';
    }

    // Same ranking as the overview search (name, keywords, then by how often
    // the app is used), plus apps whose description matches.
    _searchApps(query) {
        const usage = Shell.AppUsage.get_default();
        const found = Shell.AppSystem.search(query)
            .flatMap(group => group.sort((a, b) => usage.compare(a, b)))
            .map(id => this._appSystem.lookup_app(id))
            .filter(app => app?.get_app_info()?.should_show());
        for (const app of this._getApps()) {
            if (!found.includes(app) && this._matches(app, query))
                found.push(app);
        }
        return found;
    }

    // Built-in shell actions the overview search also offers, such as
    // "Take a Screenshot", which has no app of its own.
    _addSystemActions(ids) {
        for (const id of ids) {
            this._listBox.add_child(this._makeItem({
                iconName: this._systemActions.getIconName(id),
                iconSize: APP_ICON_SIZE,
                label: this._systemActions.getName(id),
                keepOpen: true,
                onActivate: button => {
                    if (button !== 1)
                        return;
                    // Close without animation so the screenshot UI or a
                    // dialog doesn't open over the fading menu
                    this.menu.close(BoxPointer.PopupAnimation.NONE);
                    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                        // The screenshot action waits for the overview to
                        // hide, which never happens outside it
                        if (id === 'open-screenshot-ui')
                            Screenshot.showScreenshotUI();
                        else if (['logout', 'power-off', 'restart'].includes(id))
                            new EndSessionPrompt(id).open();
                        else
                            this._systemActions.activateAction(id);
                        return GLib.SOURCE_REMOVE;
                    });
                },
            }));
        }
    }

    _matches(app, query) {
        const info = app.get_app_info();
        return [
            app.get_name(),
            info.get_description(),
            info.get_executable(),
            ...(info.get_keywords?.() ?? []),
        ].some(text => text?.toLowerCase().includes(query));
    }

    _getApps() {
        // get_installed() returns Gio.AppInfo objects, not Shell.App
        this._appsCache ??= this._appSystem.get_installed()
            .filter(info => info.should_show())
            .map(info => this._appSystem.lookup_app(info.get_id()))
            .filter(Boolean)
            .sort((a, b) => a.get_name().localeCompare(b.get_name()));
        return this._appsCache;
    }

    _getPinnedApps() {
        const ids = this._settings.get_strv('pinned-apps');
        if (this._settings.get_boolean('show-favorites'))
            ids.push(...this._appFavorites.getFavorites().map(app => app.get_id()));
        return [...new Set(ids)]
            .map(id => this._appSystem.lookup_app(id))
            .filter(Boolean);
    }

    _openContextMenu(item, app) {
        this._contextMenu?.destroy();
        this._contextMenu = new AppContextMenu(item, app, this);
        this._contextMenuManager ??= new PopupMenu.PopupMenuManager(this);
        this._contextMenuManager.addMenu(this._contextMenu);
        const menu = this._contextMenu;
        menu.connect('open-state-changed', (_menu, open) => {
            if (!open) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    menu.destroy();
                    if (this._contextMenu === menu)
                        this._contextMenu = null;
                    return GLib.SOURCE_REMOVE;
                });
            }
        });
        menu.open(true);
        menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
    }

    _launchFirst(ids) {
        ids.map(id => this._appSystem.lookup_app(id)).find(Boolean)?.activate();
    }

    _openPath(path) {
        Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_path(path).get_uri(),
            global.create_app_launch_context(0, -1));
    }

    destroy() {
        this._contextMenu?.destroy();
        this._settings.disconnectObject(this);
        this._appFavorites.disconnectObject(this);
        this._appSystem.disconnectObject(this);
        this._user?.disconnectObject(this);
        this._monitorAnchor?.destroy();
        this._monitorAnchor = null;
        super.destroy();
    }
});
