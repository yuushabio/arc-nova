'use strict';

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    applyDesktopLook, hasSavedDesktopLook, isIconThemeInstalled, pickIconTheme, restoreDesktopLook,
} from './desktopLook.js';
import {THEMES} from './themes.js';

const ICON_PACKS = [
    ['Papirus', 'papirus-icon-theme'],
    ['Numix-Circle', 'numix-icon-theme-circle'],
];

export default class ArcNovaPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings('org.gnome.shell.extensions.arc-nova');
        const page = new Adw.PreferencesPage({
            title: 'Arc Nova',
            icon_name: 'start-here-symbolic',
        });

        const buttonGroup = new Adw.PreferencesGroup({
            title: 'Panel Button',
            description: 'Configure the Arc Nova panel button.',
        });
        const labelRow = new Adw.EntryRow({title: 'Button Label'});
        settings.bind('menu-button-label', labelRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        buttonGroup.add(labelRow);

        const showLabelRow = new Adw.SwitchRow({title: 'Show Label'});
        settings.bind('show-button-label', showLabelRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        buttonGroup.add(showLabelRow);

        const icons = [
            ['Arc', 'arc-menu-symbolic'],
            ['Arc Logo', 'arcmenu-logo-symbolic'],
            ['Alternate Arc Logo', 'arcmenu-logo-alt-symbolic'],
            ['Arc Alt', 'arc-menu-alt-symbolic'],
            ['Classic Arc', 'arc-menu-old-symbolic'],
            ['System Start Icon', 'start-here-symbolic'],
        ];
        const iconRow = new Adw.ComboRow({
            title: 'Button Icon',
            model: Gtk.StringList.new(icons.map(([label]) => label)),
        });
        const selectedIcon = settings.get_string('menu-button-icon');
        const selectedIndex = icons.findIndex(([, icon]) => icon === selectedIcon);
        iconRow.set_selected(selectedIndex === -1 ? 0 : selectedIndex);
        iconRow.connect('notify::selected', row => {
            settings.set_string('menu-button-icon', icons[row.get_selected()][1]);
        });
        buttonGroup.add(iconRow);

        const maxResultsRow = new Adw.SpinRow({
            title: 'Max App Results',
            adjustment: new Gtk.Adjustment({
                lower: 1, upper: 200, step_increment: 1, page_increment: 10,
                value: settings.get_int('max-results'),
            }),
        });
        settings.bind('max-results', maxResultsRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        buttonGroup.add(maxResultsRow);

        const layoutGroup = new Adw.PreferencesGroup({
            title: 'Layout',
            description: 'Turn off the Ubuntu Dock extension so it does not show next to the taskbar.',
        });
        for (const [title, subtitle, key] of [
            ['Bottom Taskbar', 'Move the top bar to the bottom with pinned and running apps', 'taskbar-mode'],
            ['Show on All Monitors', 'Each monitor gets its own menu button and taskbar; the menu opens where it was clicked', 'multi-monitor'],
            ['Pinned Apps on All Monitors', 'Show the taskbar pins on every monitor, not only the main one', 'pins-on-all-monitors'],
            ['Clock on All Monitors', 'Show the taskbar date and time on every monitor; click it for the calendar', 'clock-all-monitors'],
            ['Show Desktop Button', 'A thin button at the right end of the taskbar that minimizes all windows', 'show-desktop-button'],
        ]) {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            layoutGroup.add(row);
        }

        const taskbarGroup = new Adw.PreferencesGroup({title: 'Taskbar Colour'});
        taskbarGroup.add(this._colorRow(settings));

        const clockGroup = new Adw.PreferencesGroup({
            title: 'Desktop Clock',
            description: 'The time and date on the desktop, behind your windows. Super+D shows it.',
        });
        const clockRow = new Adw.SwitchRow({title: 'Show Clock'});
        settings.bind('desktop-clock', clockRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        clockGroup.add(clockRow);
        const clockRows = [
            this._choiceRow(settings, 'desktop-clock-position', 'Position', [
                ['Top Right', 'top-right'],
                ['Top Left', 'top-left'],
                ['Bottom Right', 'bottom-right'],
                ['Bottom Left', 'bottom-left'],
                ['Centre', 'center'],
            ]),
            this._choiceRow(settings, 'desktop-clock-text', 'Text Colour', [
                ['Match Theme', 'auto'],
                ['Light', 'light'],
                ['Dark', 'dark'],
            ]),
        ];
        const clockMonitorsRow = new Adw.SwitchRow({
            title: 'On All Monitors',
            subtitle: 'Otherwise only on the main monitor',
        });
        settings.bind('desktop-clock-all-monitors', clockMonitorsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        clockRows.push(clockMonitorsRow);
        const clockSizeRow = new Adw.SpinRow({
            title: 'Size',
            subtitle: 'Percent',
            adjustment: new Gtk.Adjustment({
                lower: 50, upper: 200, step_increment: 10, page_increment: 25,
                value: settings.get_int('desktop-clock-size'),
            }),
        });
        settings.bind('desktop-clock-size', clockSizeRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        clockRows.push(clockSizeRow);
        for (const row of clockRows) {
            settings.bind('desktop-clock', row, 'sensitive', Gio.SettingsBindFlags.GET);
            clockGroup.add(row);
        }

        const keyboardGroup = new Adw.PreferencesGroup({
            title: 'Keyboard',
            description: 'Click a shortcut to change it.',
        });
        const superChoices = [
            ['Start Menu', true],
            ['Activities Overview', false],
        ];
        const superRow = new Adw.ComboRow({
            title: 'Super Key Opens',
            model: Gtk.StringList.new(superChoices.map(([label]) => label)),
            selected: settings.get_boolean('override-super-key') ? 0 : 1,
        });
        superRow.connect('notify::selected', row => {
            settings.set_boolean('override-super-key', superChoices[row.get_selected()][1]);
        });
        keyboardGroup.add(superRow);
        // The last two are GNOME's own shortcuts (also in Settings > Keyboard);
        // Arc Nova handles Show Desktop itself while it is enabled
        const shellKeys = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        const wmKeys = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
        for (const [keySettings, key, title, subtitle] of [
            [settings, 'toggle-menu-shortcut', 'Open Start Menu', 'On the monitor under the pointer'],
            [shellKeys, 'toggle-overview', 'Show All Windows', 'The Activities overview, like the Super key in stock Ubuntu'],
            [wmKeys, 'show-desktop', 'Show Desktop', 'Minimize all windows; press again to bring them back'],
        ])
            keyboardGroup.add(this._shortcutRow(keySettings, key, title, subtitle));

        const contentGroup = new Adw.PreferencesGroup({
            title: 'Menu Content',
            description: 'Right-click an app in the menu to pin it to Start or the taskbar. Drag taskbar icons to reorder them.',
        });
        for (const [title, key] of [
            ['Also Show Taskbar Pins', 'show-favorites'],
            ['Show System Shortcuts', 'show-system-actions'],
        ]) {
            const row = new Adw.SwitchRow({title});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            contentGroup.add(row);
        }

        const pinnedGroup = new Adw.PreferencesGroup({
            title: 'Pinned Applications',
            description: 'Enter comma-separated .desktop IDs, for example org.gnome.Nautilus.desktop.',
        });
        const pinnedRow = new Adw.EntryRow({title: 'Desktop IDs'});
        pinnedRow.set_text(settings.get_strv('pinned-apps').join(', '));
        pinnedRow.connect('changed', row => {
            const ids = row.get_text().split(',')
                .map(id => id.trim())
                .filter(Boolean);
            settings.set_strv('pinned-apps', ids);
        });
        pinnedGroup.add(pinnedRow);

        page.add(layoutGroup);
        page.add(taskbarGroup);
        page.add(clockGroup);
        page.add(keyboardGroup);
        page.add(buttonGroup);
        page.add(contentGroup);
        page.add(pinnedGroup);
        window.set_default_size(760, 820);
        window.add(this._buildThemesPage(settings));
        window.add(page);
    }

    // A drop-down for a string setting: choices are [label, value] pairs
    _choiceRow(settings, key, title, choices) {
        const row = new Adw.ComboRow({
            title,
            model: Gtk.StringList.new(choices.map(([label]) => label)),
        });
        const sync = () => {
            const index = choices.findIndex(([, value]) => value === settings.get_string(key));
            if (index !== -1 && row.selected !== index)
                row.selected = index;
        };
        sync();
        row.connect('notify::selected', () => {
            const [, value] = choices[row.selected];
            if (value !== settings.get_string(key))
                settings.set_string(key, value);
        });
        settings.connect(`changed::${key}`, sync);
        return row;
    }

    // Taskbar colour: a colour button, plus a reset back to the theme's colour.
    _colorRow(settings) {
        const row = new Adw.ActionRow({
            title: 'Custom Colour',
            subtitle: 'Icons and text switch between light and dark to stay readable',
        });
        const dialog = new Gtk.ColorDialog({with_alpha: true, title: 'Taskbar Colour'});
        const button = new Gtk.ColorDialogButton({dialog, valign: Gtk.Align.CENTER});
        const reset = new Gtk.Button({
            label: 'Use Theme Colour',
            valign: Gtk.Align.CENTER,
        });
        reset.add_css_class('flat');

        // Set while copying the setting into the button, so that doesn't
        // count as the user picking a colour
        let syncing = false;
        const sync = () => {
            const value = settings.get_string('taskbar-color');
            const rgba = new Gdk.RGBA();
            const custom = value !== '' && rgba.parse(value);
            row.subtitle = custom
                ? 'Icons and text switch between light and dark to stay readable'
                : 'Using the theme’s colour';
            reset.sensitive = custom;
            if (custom && !button.rgba.equal(rgba)) {
                syncing = true;
                button.rgba = rgba;
                syncing = false;
            }
        };
        button.connect('notify::rgba', () => {
            if (!syncing)
                settings.set_string('taskbar-color', button.rgba.to_string());
        });
        reset.connect('clicked', () => settings.set_string('taskbar-color', ''));
        settings.connect('changed::taskbar-color', sync);
        sync();

        row.add_suffix(reset);
        row.add_suffix(button);
        return row;
    }

    // A shortcut row: shows the current accelerator and records a new one in
    // a small dialog (Esc cancels, Backspace disables the shortcut).
    _shortcutRow(settings, key, title, subtitle) {
        const label = new Gtk.ShortcutLabel({
            disabled_text: 'Disabled',
            valign: Gtk.Align.CENTER,
        });
        // Some GNOME shortcuts have several; show the shortest (Super+D
        // rather than Ctrl+Super+D)
        const sync = () => {
            const [shortest] = settings.get_strv(key).sort((a, b) => a.length - b.length);
            label.accelerator = shortest ?? '';
        };
        settings.connect(`changed::${key}`, sync);
        sync();

        const row = new Adw.ActionRow({title, subtitle, activatable: true});
        row.add_suffix(label);
        row.connect('activated', () => {
            const prompt = new Adw.StatusPage({
                icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
                title: 'Press the New Shortcut',
                description: `For “${title}”. Esc cancels, Backspace disables it.`,
            });
            const dialog = new Adw.Dialog({
                title,
                content_width: 420,
                child: prompt,
            });
            const controller = new Gtk.EventControllerKey();
            controller.connect('key-pressed', (_controller, keyval, keycode, state) => {
                const mods = state & Gtk.accelerator_get_default_mod_mask();
                if (!mods && keyval === Gdk.KEY_Escape) {
                    dialog.close();
                    return Gdk.EVENT_STOP;
                }
                if (!mods && keyval === Gdk.KEY_BackSpace) {
                    settings.set_strv(key, []);
                    dialog.close();
                    return Gdk.EVENT_STOP;
                }
                const lower = Gdk.keyval_to_lower(keyval);
                if (!Gtk.accelerator_valid(lower, mods))
                    return Gdk.EVENT_STOP;
                settings.set_strv(key, [Gtk.accelerator_name_with_keycode(null, lower, keycode, mods)]);
                dialog.close();
                return Gdk.EVENT_STOP;
            });
            dialog.add_controller(controller);
            dialog.present(row);
        });
        return row;
    }

    _buildThemesPage(settings) {
        const page = new Adw.PreferencesPage({
            title: 'Themes',
            icon_name: 'applications-graphics-symbolic',
        });

        const galleryGroup = new Adw.PreferencesGroup({
            title: 'Themes',
            description: 'Each theme styles the menu and taskbar, and can also set a matching wallpaper, icon theme, accent colour and light or dark style.',
        });
        const flowBox = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.SINGLE,
            homogeneous: true,
            min_children_per_line: 2,
            max_children_per_line: 4,
            column_spacing: 12,
            row_spacing: 12,
            margin_top: 6,
        });
        const children = THEMES.map(theme => {
            const child = new Gtk.FlowBoxChild({child: this._themeCard(theme)});
            child._themeId = theme.id;
            flowBox.append(child);
            return child;
        });
        const syncSelection = () => {
            const current = children.find(child => child._themeId === settings.get_string('menu-theme'));
            if (current)
                flowBox.select_child(current);
        };
        syncSelection();
        flowBox.connect('child-activated', (_box, child) => {
            const theme = THEMES.find(t => t.id === child._themeId);
            settings.set_string('menu-theme', theme.id);
            if (theme.id === 'default') {
                restoreDesktopLook(settings);
            } else if (settings.get_boolean('apply-desktop-look')) {
                try {
                    applyDesktopLook(settings, this.path, theme);
                } catch (e) {
                    console.error(`Arc Nova: could not apply ${theme.id}: ${e.message}`);
                }
            }
            restoreRow.sensitive = hasSavedDesktopLook(settings);
        });
        galleryGroup.add(flowBox);
        page.add(galleryGroup);

        const optionsGroup = new Adw.PreferencesGroup();
        const applyRow = new Adw.SwitchRow({
            title: 'Change Desktop Too',
            subtitle: 'Set the theme’s wallpaper, icons, accent colour and light/dark style',
        });
        settings.bind('apply-desktop-look', applyRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        optionsGroup.add(applyRow);

        const restoreRow = new Adw.ActionRow({
            title: 'Restore Original Desktop',
            subtitle: 'Put back the wallpaper, icons and colours from before the first theme',
            sensitive: hasSavedDesktopLook(settings),
        });
        const restoreButton = new Gtk.Button({label: 'Restore', valign: Gtk.Align.CENTER});
        restoreButton.connect('clicked', () => {
            restoreDesktopLook(settings);
            settings.set_string('menu-theme', 'default');
            syncSelection();
            restoreRow.sensitive = false;
        });
        restoreRow.add_suffix(restoreButton);
        optionsGroup.add(restoreRow);
        page.add(optionsGroup);

        const missing = ICON_PACKS.filter(([name]) => !isIconThemeInstalled(name));
        if (missing.length) {
            const command = `sudo apt install ${missing.map(([, pkg]) => pkg).join(' ')}`;
            const hintGroup = new Adw.PreferencesGroup({
                title: 'Icon Packs',
                description: `Themes look best with ${missing.map(([name]) => name).join(' and ')} icons. Until they are installed a matching Yaru variant is used. Install them with:`,
            });
            const commandRow = new Adw.ActionRow({title: command, title_selectable: true});
            commandRow.add_css_class('monospace');
            const copyButton = new Gtk.Button({
                icon_name: 'edit-copy-symbolic',
                valign: Gtk.Align.CENTER,
                tooltip_text: 'Copy',
            });
            copyButton.add_css_class('flat');
            copyButton.connect('clicked', button => button.get_clipboard().set(command));
            commandRow.add_suffix(copyButton);
            hintGroup.add(commandRow);
            page.add(hintGroup);
        }
        return page;
    }

    _themeCard(theme) {
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            margin_top: 6,
            margin_bottom: 6,
            margin_start: 6,
            margin_end: 6,
        });
        const thumb = `${this.path}/media/wallpapers/thumbs/${theme.id}.jpg`;
        let preview;
        if (theme.wallpaper && GLib.file_test(thumb, GLib.FileTest.EXISTS)) {
            preview = Gtk.Picture.new_for_filename(thumb);
            preview.content_fit = Gtk.ContentFit.COVER;
        } else {
            preview = new Gtk.Image({icon_name: 'preferences-desktop-appearance-symbolic', pixel_size: 48});
            preview.add_css_class('card');
        }
        preview.set_size_request(192, 108);
        preview.overflow = Gtk.Overflow.HIDDEN;
        preview.add_css_class('card');
        box.append(preview);

        box.append(new Gtk.Label({label: theme.name, xalign: 0, css_classes: ['heading']}));
        const iconTheme = pickIconTheme(theme);
        const details = theme.wallpaper
            ? `${theme.wallpaper} · ${iconTheme ?? 'Yaru'} icons`
            : 'Keeps your wallpaper and icons';
        box.append(new Gtk.Label({
            label: details,
            xalign: 0,
            ellipsize: Pango.EllipsizeMode.END,
            css_classes: ['caption', 'dim-label'],
        }));
        return box;
    }
}
