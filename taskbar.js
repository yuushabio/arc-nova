'use strict';

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {ArcNovaButton, pinToTaskbar} from './menu.js';

const TASKBAR_ICON_SIZE = 24;
const LABEL_SHOW_TIME = 400;
const PREVIEW_WIDTH = 240;
const PREVIEW_HEIGHT = 150;
const PREVIEW_ICON_SIZE = 16;

function setStatusMenusArrowSide(side) {
    for (const indicator of Object.values(Main.panel.statusArea))
        indicator.menu?._boxPointer?.updateArrowSide(side);
}

// Turns the stock top bar into a bottom taskbar: moves it to the bottom of
// the primary monitor, hides Activities and moves the clock to the right.
export class PanelLayout {
    enable() {
        const layout = Main.layoutManager;
        this._injections = new InjectionManager();
        // _updateBoxes() pins the panel to the top on every monitor change
        this._injections.overrideMethod(layout, '_updateBoxes', original => function () {
            original.call(this);
            PanelLayout.moveToBottom();
        });
        // The taskbar is taller than the top bar; set that before placing it.
        // 'notify::height' doesn't fire on relayout, so follow the allocation
        Main.panel.add_style_class_name('arcnova-bottom-panel');
        layout.panelBox.connectObject('notify::allocation', () => PanelLayout.moveToBottom(), this);
        PanelLayout.moveToBottom();

        Main.panel.statusArea.activities?.container.hide();

        const clock = Main.panel.statusArea.dateMenu?.container;
        if (clock) {
            this._clockParent = clock.get_parent();
            this._clockIndex = this._clockParent.get_children().indexOf(clock);
            this._clockParent.remove_child(clock);
            Main.panel._rightBox.add_child(clock);
        }
        setStatusMenusArrowSide(St.Side.BOTTOM);
    }

    static moveToBottom() {
        const {panelBox, primaryMonitor} = Main.layoutManager;
        if (!primaryMonitor)
            return;
        const y = primaryMonitor.y + primaryMonitor.height - panelBox.height;
        // Only move when needed: moving changes the allocation, which calls this again
        if (panelBox.x !== primaryMonitor.x || panelBox.y !== y)
            panelBox.set_position(primaryMonitor.x, y);
    }

    disable() {
        const layout = Main.layoutManager;
        this._injections.clear();
        this._injections = null;
        layout.panelBox.disconnectObject(this);
        layout._updateBoxes();

        Main.panel.remove_style_class_name('arcnova-bottom-panel');
        Main.panel.statusArea.activities?.container.show();

        const clock = Main.panel.statusArea.dateMenu?.container;
        if (clock && this._clockParent) {
            clock.get_parent()?.remove_child(clock);
            this._clockParent.insert_child_at_index(clock, this._clockIndex);
        }
        this._clockParent = null;
        setStatusMenusArrowSide(St.Side.TOP);
    }
}

// Apps whose launchers share a window class are one taskbar entry. Chrome,
// for one, ships a visible and a hidden launcher with the same class, and
// GNOME may file its windows under either.
function appKey(app) {
    // Only window-backed apps (no launcher) fall back to their window's
    // class; a launcher's key must not change once its app is running
    const info = app.get_app_info();
    const wmClass = info ? info.get_startup_wm_class() : app.get_windows()[0]?.get_wm_class();
    return wmClass ? `wm:${wmClass.toLowerCase()}` : `id:${app.get_id()}`;
}

// The order the windows were opened in, like Windows: it doesn't change when
// a window gets focus, and it's the same on every monitor's taskbar.
function byOpenOrder(a, b) {
    return a.get_stable_sequence() - b.get_stable_sequence();
}

// Live previews of an app's windows, like the Windows taskbar's thumbnail
// popup: click or Enter picks one, arrows, Tab or the scroll wheel move
// between them and the × closes one.
class WindowPicker extends PopupMenu.PopupMenu {
    constructor(sourceActor, arrowSide, themeClass) {
        super(sourceActor, 0.5, arrowSide);
        this.actor.add_style_class_name('arcnova-window-picker');
        if (themeClass)
            this.actor.add_style_class_name(themeClass);

        this._row = new St.BoxLayout({style_class: 'arcnova-window-picker-row'});
        this._scrollView = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.NEVER,
            // Below the previews, not on top of them: an overlay scrollbar
            // sits under the previews' buttons, which take its clicks
            overlay_scrollbars: false,
            child: this._row,
        });
        this.box.add_child(this._scrollView);
        // The scroll view would take the wheel itself (and, scrolling only
        // sideways, ignore it), so handle it there before St does
        this._scrollView.connect('scroll-event', (_actor, event) => this._onScroll(event));
        this.actor.connect('scroll-event', (_actor, event) => this._onScroll(event));

        Main.uiGroup.add_child(this.actor);
        this.actor.hide();
    }

    show(windows) {
        this._row.destroy_all_children();
        for (const window of windows)
            this._row.add_child(this._makePreview(window));

        // Scroll only when the previews don't fit; St otherwise shows an
        // empty scrollbar
        const monitor = Main.layoutManager.findMonitorForActor(this.sourceActor);
        const maxWidth = Math.round(monitor.width * 0.9);
        const [, rowWidth] = this._row.get_preferred_width(-1);
        this._scrollView.hscrollbar_policy = rowWidth > maxWidth
            ? St.PolicyType.AUTOMATIC : St.PolicyType.NEVER;
        this._scrollView.style = `max-width: ${maxWidth}px;`;

        this.open(BoxPointer.PopupAnimation.FULL);
        // Preselect the window after the active one, so a click then Enter
        // switches between an app's two most recent windows
        const previews = this._row.get_children();
        const focused = previews.findIndex(preview => preview.metaWindow.has_focus());
        this.select(focused === -1 ? 0 : (focused + 1) % previews.length);
    }

    select(index) {
        const previews = this._row.get_children();
        if (!previews.length)
            return;
        const preview = previews[(index + previews.length) % previews.length];
        preview.grab_key_focus();
        const adjustment = this._scrollView.hadjustment;
        const box = preview.get_allocation_box();
        if (box.x1 < adjustment.value)
            adjustment.value = box.x1;
        else if (box.x2 > adjustment.value + adjustment.page_size)
            adjustment.value = box.x2 - adjustment.page_size;
    }

    cycle(step) {
        const previews = this._row.get_children();
        const current = previews.findIndex(preview => preview.has_key_focus());
        this.select(current + step);
    }

    _onScroll(event) {
        const direction = event.get_scroll_direction();
        if (direction === Clutter.ScrollDirection.UP || direction === Clutter.ScrollDirection.LEFT)
            this.cycle(-1);
        else if (direction === Clutter.ScrollDirection.DOWN || direction === Clutter.ScrollDirection.RIGHT)
            this.cycle(1);
        return Clutter.EVENT_STOP;
    }

    _makePreview(window) {
        const preview = new St.Button({
            style_class: 'arcnova-window-preview',
            can_focus: true,
            track_hover: true,
        });
        preview.metaWindow = window;
        // Fixed width, so long titles ellipsize instead of widening the card
        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            width: PREVIEW_WIDTH,
        });
        preview.set_child(box);

        const header = new St.BoxLayout({style_class: 'arcnova-window-preview-header'});
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        if (app)
            header.add_child(app.create_icon_texture(PREVIEW_ICON_SIZE));
        const title = new St.Label({
            text: window.get_title() ?? app?.get_name() ?? '',
            style_class: 'arcnova-window-preview-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        header.add_child(title);
        const close = new St.Button({
            style_class: 'arcnova-window-preview-close',
            accessible_name: 'Close window',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 12}),
        });
        close.connect('clicked', () => window.delete(global.get_current_time()));
        header.add_child(close);
        box.add_child(header);

        const thumbnail = new St.Widget({
            style_class: 'arcnova-window-preview-thumbnail',
            layout_manager: new Clutter.BinLayout(),
            width: PREVIEW_WIDTH,
            height: PREVIEW_HEIGHT,
        });
        const windowActor = window.get_compositor_private();
        const frame = window.get_frame_rect();
        if (windowActor && frame.width > 0 && frame.height > 0) {
            // Clone the whole actor but size it from the frame, so the
            // invisible shadow margins don't shrink the window
            const scale = Math.min(PREVIEW_WIDTH / frame.width, PREVIEW_HEIGHT / frame.height, 1);
            const clip = new St.Widget({
                width: Math.round(frame.width * scale),
                height: Math.round(frame.height * scale),
                clip_to_allocation: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            const [actorX, actorY] = [windowActor.x, windowActor.y];
            const clone = new Clutter.Clone({
                source: windowActor,
                width: windowActor.width * scale,
                height: windowActor.height * scale,
                x: (actorX - frame.x) * scale,
                y: (actorY - frame.y) * scale,
            });
            clip.add_child(clone);
            thumbnail.add_child(clip);
        }
        box.add_child(thumbnail);

        preview.connect('clicked', () => {
            this.close();
            Main.activateWindow(window);
        });
        preview.connect('notify::hover', () => {
            if (preview.hover)
                preview.grab_key_focus();
        });
        window.connectObject('unmanaged', () => {
            preview.destroy();
            if (!this._row.get_n_children())
                this.close();
        }, preview);
        return preview;
    }
}

const TaskbarButton = GObject.registerClass({
    GTypeName: 'ArcNovaTaskbarButton',
}, class TaskbarButton extends St.Button {
    _init(group, taskbar) {
        super._init({
            style_class: 'arcnova-taskbar-button',
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE,
            accessible_name: group.app.get_name(),
            y_expand: true,
        });
        this.key = group.key;
        this.app = group.app;
        this.apps = group.apps;
        this.pinned = group.pinned;
        this._taskbar = taskbar;
        this._menuManager = new PopupMenu.PopupMenuManager(this);

        const box = new St.Widget({layout_manager: new Clutter.BinLayout(), y_expand: true});
        const icon = this.app.create_icon_texture(TASKBAR_ICON_SIZE);
        icon.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        box.add_child(icon);
        this._icon = icon;
        this._indicator = new St.Widget({
            style_class: 'arcnova-taskbar-indicator',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
        });
        box.add_child(this._indicator);
        this.set_child(box);

        // Only the taskbar holding the pins can reorder them
        if (taskbar.canReorder) {
            this._delegate = this;
            this._draggable = DND.makeDraggable(this);
            this._draggable.connect('drag-begin', () => {
                this._hideLabel();
                this._dragging = true;
                this.opacity = 60;
                taskbar.dragBegin(this);
            });
            this._draggable.connect('drag-end', () => {
                this._dragging = false;
                this.opacity = 255;
                taskbar.dragEnd();
            });
        }

        this.connect('clicked', (_button, button) => {
            if (!this._dragging)
                this._onClicked(button);
        });
        this.connect('scroll-event', (_actor, event) => this._picker?.isOpen
            ? this._picker._onScroll(event) : Clutter.EVENT_PROPAGATE);
        this.connect('notify::hover', () => this._syncLabel());
        this.connect('destroy', () => this._onDestroy());
        this.sync();
    }

    setGroup(group) {
        this.app = group.app;
        this.apps = group.apps;
        this.pinned = group.pinned;
        this.sync();
    }

    getDragActor() {
        return this.app.create_icon_texture(TASKBAR_ICON_SIZE);
    }

    getDragActorSource() {
        return this._icon;
    }

    // All of the app's windows, on any monitor, oldest first
    _windows() {
        return this.apps.flatMap(app => app.get_windows())
            .filter(window => !window.is_skip_taskbar())
            .sort(byOpenOrder);
    }

    sync() {
        const windows = this._windows();
        this._indicator.visible = windows.length > 0;
        if (windows.length > 1)
            this._indicator.add_style_class_name('multiple');
        else
            this._indicator.remove_style_class_name('multiple');
        if (windows.some(window => window.has_focus()))
            this.add_style_pseudo_class('focused');
        else
            this.remove_style_pseudo_class('focused');
    }

    _onClicked(button) {
        this._hideLabel();
        if (button === 3) {
            this._openContextMenu();
            return;
        }

        const windows = this._windows();
        if (button === 2) {
            this.app.open_new_window(-1);
        } else if (!windows.length) {
            this.app.activate();
        } else if (windows.length === 1) {
            const [window] = windows;
            if (window.has_focus() && !window.minimized)
                window.minimize();
            else
                Main.activateWindow(window);
        } else {
            this._openPicker(windows);
        }
    }

    _openPicker(windows) {
        if (!this._picker) {
            this._picker = new WindowPicker(this, this._taskbar.arrowSide, this._taskbar.themeClass);
            this._picker.connect('open-state-changed', (_menu, open) => {
                if (open)
                    this.add_style_pseudo_class('active');
                else
                    this.remove_style_pseudo_class('active');
            });
            this._menuManager.addMenu(this._picker);
        }
        this._picker.show(windows);
    }

    _openContextMenu() {
        if (!this._menu) {
            this._menu = new AppMenu(this, this._taskbar.arrowSide, {
                favoritesSection: true,
                showSingleWindows: true,
            });
            this._menu.connect('open-state-changed', (_menu, open) => {
                if (open)
                    this.add_style_pseudo_class('active');
                else
                    this.remove_style_pseudo_class('active');
            });
            this._menuManager.addMenu(this._menu);
            Main.uiGroup.add_child(this._menu.actor);
            this._menu.actor.hide();
        }
        // The running app knows the windows; the pinned one may have none
        this._menu.setApp(this.apps.find(app => app.get_n_windows() > 0) ?? this.app);
        this._menu.open(BoxPointer.PopupAnimation.FULL);
    }

    _syncLabel() {
        if (this._labelTimeoutId) {
            GLib.source_remove(this._labelTimeoutId);
            this._labelTimeoutId = 0;
        }
        if (!this.hover || this._menu?.isOpen || this._picker?.isOpen) {
            this._hideLabel();
            return;
        }
        this._labelTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LABEL_SHOW_TIME, () => {
            this._labelTimeoutId = 0;
            this._showLabel();
            return GLib.SOURCE_REMOVE;
        });
    }

    _showLabel() {
        this._label ??= new St.Label({
            style_class: 'dash-label arcnova-taskbar-label',
            text: this.app.get_name(),
        });
        if (!this._label.get_parent())
            Main.uiGroup.add_child(this._label);
        const [x, y] = this.get_transformed_position();
        const [labelWidth, labelHeight] = this._label.get_size();
        const monitor = Main.layoutManager.findMonitorForActor(this);
        const labelX = Math.clamp(x + (this.width - labelWidth) / 2,
            monitor.x, monitor.x + monitor.width - labelWidth);
        const gap = 6;
        const labelY = this._taskbar.arrowSide === St.Side.BOTTOM
            ? y - labelHeight - gap
            : y + this.height + gap;
        this._label.set_position(Math.round(labelX), Math.round(labelY));
        this._label.show();
    }

    _hideLabel() {
        this._label?.hide();
    }

    _onDestroy() {
        if (this._labelTimeoutId)
            GLib.source_remove(this._labelTimeoutId);
        this._label?.destroy();
        this._menu?.destroy();
        this._picker?.destroy();
    }
});

// Pinned (GNOME favorites) and running apps. With monitorIndex >= 0 it only
// lists running apps that have windows on that monitor.
export const Taskbar = GObject.registerClass({
    GTypeName: 'ArcNovaTaskbar',
}, class Taskbar extends St.BoxLayout {
    _init({monitorIndex = -1, showFavorites = true, arrowSide = St.Side.BOTTOM, themeClass = null}) {
        super._init({style_class: 'arcnova-taskbar', y_expand: true});
        this.monitorIndex = monitorIndex;
        this.arrowSide = arrowSide;
        this.themeClass = themeClass;
        this._showFavorites = showFavorites;
        this.canReorder = showFavorites;
        if (this.canReorder)
            this._delegate = this;
        this._appSystem = Shell.AppSystem.get_default();
        this._appFavorites = AppFavorites.getAppFavorites();

        const queueRebuild = () => this._queueRebuild();
        this._appSystem.connectObject('app-state-changed', queueRebuild, this);
        this._appFavorites.connectObject('changed', queueRebuild, this);
        global.display.connectObject(
            'window-created', queueRebuild,
            'window-entered-monitor', queueRebuild,
            'window-left-monitor', queueRebuild,
            'notify::focus-window', () => this._sync(),
            this);
        global.window_manager.connectObject(
            'minimize', () => this._sync(),
            'unminimize', () => this._sync(),
            'destroy', queueRebuild,
            this);
        this.connect('destroy', () => {
            if (this._rebuildId)
                GLib.source_remove(this._rebuildId);
        });
        this._rebuild();
    }

    _queueRebuild() {
        this._rebuildId ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._rebuildId = 0;
            this._rebuild();
            return GLib.SOURCE_REMOVE;
        });
    }

    _appHasWindowsHere(app) {
        return app.get_windows().some(window => !window.is_skip_taskbar() &&
            (this.monitorIndex < 0 || window.get_monitor() === this.monitorIndex));
    }

    _rebuild() {
        const groups = [];
        const groupFor = app => {
            const key = appKey(app);
            let group = groups.find(g => g.key === key);
            if (!group) {
                group = {key, app, apps: [], pinned: false};
                groups.push(group);
            }
            if (!group.apps.includes(app))
                group.apps.push(app);
            return group;
        };

        if (this._showFavorites) {
            for (const app of this._appFavorites.getFavorites())
                groupFor(app).pinned = true;
        }
        for (const app of this._appSystem.get_running()) {
            const pinned = groups.some(group => group.key === appKey(app));
            if (pinned || this._appHasWindowsHere(app))
                groupFor(app);
        }

        const existing = new Map(this.get_children().map(button => [button.key, button]));
        groups.forEach((group, index) => {
            let button = existing.get(group.key);
            existing.delete(group.key);
            if (!button) {
                button = new TaskbarButton(group, this);
                this.insert_child_at_index(button, index);
            } else {
                this.set_child_at_index(button, index);
                button.setGroup(group);
            }
        });
        for (const button of existing.values())
            button.destroy();
    }

    _sync() {
        for (const button of this.get_children())
            button.sync();
    }

    // Drag and drop: the dragged icon moves live between its neighbours and
    // stays inside the pinned group; dropping a running app there pins it.
    dragBegin(button) {
        this._dragButton = button;
    }

    dragEnd() {
        this._dragButton = null;
        // Undo the live reordering if the drop was cancelled
        this._queueRebuild();
    }

    handleDragOver(source, _actor, x) {
        if (source !== this._dragButton)
            return DND.DragMotionResult.CONTINUE;

        const buttons = this.get_children();
        const others = buttons.filter(button => button !== source);
        let index = others.findIndex(button => x < button.x + button.width / 2);
        if (index === -1)
            index = others.length;
        // Pinned icons come first; the dragged one may join or move within them
        const pinnedCount = others.filter(button => button.pinned).length;
        index = Math.min(index, pinnedCount);
        if (buttons.indexOf(source) !== index)
            this.set_child_at_index(source, index);
        return DND.DragMotionResult.MOVE_DROP;
    }

    acceptDrop(source) {
        if (source !== this._dragButton)
            return false;
        const position = this.get_children().indexOf(source);
        const id = source.app.get_id();
        if (source.pinned)
            this._appFavorites.moveFavoriteToPos(id, position);
        else
            pinToTaskbar(id, position);
        return true;
    }

    destroy() {
        this._appSystem.disconnectObject(this);
        this._appFavorites.disconnectObject(this);
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        super.destroy();
    }
});

// The thin strip at the right end of the taskbar, as on Windows.
export function makeShowDesktopButton(onClicked) {
    const button = new St.Button({
        style_class: 'arcnova-show-desktop',
        accessible_name: 'Show desktop',
        track_hover: true,
        y_expand: true,
    });
    button.connect('clicked', onClicked);
    return button;
}

// A copy of the main taskbar clock for another monitor: the same text, and a
// click opens GNOME's calendar, pointed at this clock while it is open.
const MirrorClock = GObject.registerClass({
    GTypeName: 'ArcNovaMirrorClock',
}, class MirrorClock extends St.Button {
    _init() {
        super._init({
            style_class: 'panel-button clock-display arcnova-mirror-clock',
            can_focus: true,
            track_hover: true,
            y_expand: true,
        });
        this._dateMenu = Main.panel.statusArea.dateMenu;
        this._label = new St.Label({style_class: 'clock', y_align: Clutter.ActorAlign.CENTER});
        this.set_child(this._label);

        const source = this._dateMenu?._clockDisplay;
        if (source) {
            source.connectObject('notify::text', () => {
                this._label.text = source.text;
            }, this);
            this._label.text = source.text;
        }
        this.connect('clicked', () => this._toggleCalendar());
        this.connect('destroy', () => this._onDestroy());
    }

    _toggleCalendar() {
        const menu = this._dateMenu?.menu;
        if (!menu)
            return;
        if (menu.isOpen) {
            menu.close();
            return;
        }
        menu.sourceActor = menu.focusActor = this;
        this.add_style_pseudo_class('active');
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (!open)
                this._restoreCalendar();
        }, this);
        menu.open(BoxPointer.PopupAnimation.FULL);
    }

    _restoreCalendar() {
        const menu = this._dateMenu?.menu;
        menu?.disconnectObject(this);
        if (menu?.sourceActor === this)
            menu.sourceActor = menu.focusActor = this._dateMenu;
        this.remove_style_pseudo_class('active');
    }

    _onDestroy() {
        if (this._dateMenu?.menu?.sourceActor === this)
            this._dateMenu.menu.close(BoxPointer.PopupAnimation.NONE);
        this._restoreCalendar();
        this._dateMenu?._clockDisplay?.disconnectObject(this);
    }
});

// A bar with its own menu button and taskbar on a non-primary monitor.
export const SecondaryPanel = GObject.registerClass({
    GTypeName: 'ArcNovaSecondaryPanel',
}, class SecondaryPanel extends St.BoxLayout {
    _init({monitorIndex, settings, extension, atBottom, themeClass, panelColor,
        showFavorites, showDesktop, showClock}) {
        super._init({
            style_class: 'arcnova-secondary-panel',
            reactive: true,
        });
        this.monitorIndex = monitorIndex;
        this._atBottom = atBottom;
        const side = atBottom ? St.Side.BOTTOM : St.Side.TOP;

        if (themeClass)
            this.add_style_class_name(themeClass);
        if (panelColor) {
            for (const name of panelColor.classes)
                this.add_style_class_name(name);
        } else if (!themeClass) {
            // Borrow the main panel's colour so both bars look alike
            const color = Main.panel.get_theme_node().get_background_color();
            this.style = `background-color: rgba(${color.red}, ${color.green}, ${color.blue}, ${color.alpha / 255});`;
        }

        this.button = new ArcNovaButton(settings, extension);
        this.button.setArrowSide(side);
        // PanelMenu.Button expands horizontally; in this plain box layout
        // that would stretch it across the bar and centre the menu on it
        this.button.x_expand = false;
        this.button.container.y_expand = true;
        this.add_child(this.button.container);
        this._menuManager = new PopupMenu.PopupMenuManager(this);
        this._menuManager.addMenu(this.button.menu);

        this.add_child(new Taskbar({monitorIndex, showFavorites, arrowSide: side, themeClass}));
        this.add_child(new St.Widget({x_expand: true}));
        if (showClock)
            this.add_child(new MirrorClock());
        if (showDesktop)
            this.add_child(makeShowDesktopButton(showDesktop));

        Main.layoutManager.addChrome(this, {affectsStruts: true, trackFullscreen: true});
        Main.layoutManager.panelBox.connectObject('notify::allocation', () => this._reposition(), this);
        this._reposition();
    }

    _reposition() {
        const monitor = Main.layoutManager.monitors[this.monitorIndex];
        if (!monitor)
            return;
        const height = Math.max(Main.panel.height, 1);
        this.set_size(monitor.width, height);
        this.set_position(monitor.x,
            this._atBottom ? monitor.y + monitor.height - height : monitor.y);
    }

    destroy() {
        Main.layoutManager.panelBox.disconnectObject(this);
        Main.layoutManager.removeChrome(this);
        super.destroy();
    }
});
