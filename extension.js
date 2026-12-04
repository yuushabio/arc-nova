'use strict';

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DesktopClock} from './desktopClock.js';
import {ArcNovaButton} from './menu.js';
import {PanelLayout, SecondaryPanel, Taskbar, makeShowDesktopButton} from './taskbar.js';
import {THEMES} from './themes.js';

const DEFAULT_OVERLAY_KEY_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
const MINIMIZABLE_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

// '#rrggbb', 'rgb(r, g, b)' or 'rgba(r, g, b, a)' -> [r, g, b, a] (0-255,
// alpha 0-1), or null
function parseColor(value) {
    const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
    if (hex)
        return [...hex.slice(1, 4).map(part => parseInt(part, 16)), 1];
    const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value);
    if (!rgb)
        return null;
    const [r, g, b] = rgb.slice(1, 4).map(n => Math.clamp(Math.round(Number(n)), 0, 255));
    return [r, g, b, rgb[4] === undefined ? 1 : Math.clamp(Number(rgb[4]), 0, 1)];
}

// WCAG relative luminance, 0 (black) to 1 (white)
function luminance([r, g, b]) {
    const linear = channel => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export default class ArcNovaExtension extends Extension {
    enable() {
        this._settings = this.getSettings('org.gnome.shell.extensions.arc-nova');
        this._secondaryPanels = [];
        this._buildLayout();

        this._settings.connectObject(
            'changed::taskbar-mode', () => this._rebuildLayout(),
            'changed::multi-monitor', () => this._rebuildLayout(),
            'changed::menu-theme', () => this._rebuildLayout(),
            'changed::pins-on-all-monitors', () => this._rebuildLayout(),
            'changed::show-desktop-button', () => this._rebuildLayout(),
            'changed::clock-all-monitors', () => this._rebuildLayout(),
            'changed::taskbar-color', () => this._rebuildLayout(),
            'changed::desktop-clock', () => this._rebuildClock(),
            'changed::desktop-clock-position', () => this._rebuildClock(),
            'changed::desktop-clock-all-monitors', () => this._rebuildClock(),
            'changed::desktop-clock-text', () => this._rebuildClock(),
            'changed::desktop-clock-size', () => this._rebuildClock(),
            'changed::override-super-key', () => this._syncSuperKey(),
            this);
        Main.layoutManager.connectObject('monitors-changed', () => this._rebuildLayout(), this);

        Main.wm.addKeybinding('toggle-menu-shortcut', this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._toggleMenu());
        // GNOME's own "Hide all normal windows" binding (Super+D on Ubuntu)
        // becomes the Windows-style toggle the taskbar button uses
        Main.wm.setCustomKeybindingHandler('show-desktop',
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this._toggleDesktop());
        this._syncSuperKey();
    }

    disable() {
        Main.wm.removeKeybinding('toggle-menu-shortcut');
        Meta.keybindings_set_custom_handler('show-desktop', null);
        this._desktopWindows = null;
        this._restoreSuperKey();
        this._settings.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._destroyLayout();
        this._settings = null;
    }

    _buildLayout() {
        const taskbarMode = this._settings.get_boolean('taskbar-mode');
        const side = taskbarMode ? St.Side.BOTTOM : St.Side.TOP;

        const themeId = this._settings.get_string('menu-theme');
        this._themeClass = themeId !== 'default' && THEMES.some(theme => theme.id === themeId)
            ? `arcnova-theme-${themeId}` : null;
        if (this._themeClass)
            Main.panel.add_style_class_name(this._themeClass);

        // A custom taskbar colour overrides the theme's; icons and text turn
        // dark or light to stay readable on it
        const color = parseColor(this._settings.get_string('taskbar-color'));
        this._panelColor = color ? {
            classes: ['arcnova-custom-color',
                luminance(color) > 0.45 ? 'arcnova-fg-dark' : 'arcnova-fg-light'],
        } : null;
        if (this._panelColor) {
            this._loadColorStylesheet(color);
            for (const name of this._panelColor.classes)
                Main.panel.add_style_class_name(name);
        }

        if (taskbarMode) {
            this._panelLayout = new PanelLayout();
            this._panelLayout.enable();
        }

        this._button = new ArcNovaButton(this._settings, this);
        Main.panel.addToStatusArea(this.uuid, this._button, 0, 'left');
        this._button.setArrowSide(side);

        const multiMonitor = this._settings.get_boolean('multi-monitor') &&
            Main.layoutManager.monitors.length > 1;
        if (taskbarMode) {
            this._taskbar = new Taskbar({
                monitorIndex: multiMonitor ? Main.layoutManager.primaryIndex : -1,
                arrowSide: side,
                themeClass: this._themeClass,
            });
            Main.panel._leftBox.insert_child_above(this._taskbar, this._button.container);
        }

        const showDesktop = taskbarMode && this._settings.get_boolean('show-desktop-button')
            ? () => this._toggleDesktop() : null;
        if (showDesktop) {
            this._showDesktopButton = makeShowDesktopButton(showDesktop);
            Main.panel._rightBox.add_child(this._showDesktopButton);
        }

        if (multiMonitor) {
            Main.layoutManager.monitors.forEach((monitor, monitorIndex) => {
                if (monitorIndex === Main.layoutManager.primaryIndex)
                    return;
                this._secondaryPanels.push(new SecondaryPanel({
                    monitorIndex,
                    settings: this._settings,
                    extension: this,
                    atBottom: taskbarMode,
                    themeClass: this._themeClass,
                    panelColor: this._panelColor,
                    showFavorites: this._settings.get_boolean('pins-on-all-monitors'),
                    showDesktop,
                    showClock: this._settings.get_boolean('clock-all-monitors'),
                }));
            });
        }

        this._buildClock();
    }

    _buildClock() {
        if (!this._settings.get_boolean('desktop-clock'))
            return;
        const layout = Main.layoutManager;
        const monitors = this._settings.get_boolean('desktop-clock-all-monitors')
            ? layout.monitors.map((_monitor, index) => index)
            : [layout.primaryIndex];
        let tone = this._settings.get_string('desktop-clock-text');
        if (tone === 'auto') {
            const themeId = this._settings.get_string('menu-theme');
            tone = THEMES.find(theme => theme.id === themeId)?.clockText ?? 'light';
        }
        this._clock = new DesktopClock({
            monitors,
            position: this._settings.get_string('desktop-clock-position'),
            tone,
            scale: this._settings.get_int('desktop-clock-size') / 100,
        });
    }

    _rebuildClock() {
        this._clock?.destroy();
        this._clock = null;
        this._buildClock();
    }

    _destroyLayout() {
        this._clock?.destroy();
        this._clock = null;
        for (const panel of this._secondaryPanels)
            panel.destroy();
        this._secondaryPanels = [];
        this._taskbar?.destroy();
        this._taskbar = null;
        this._showDesktopButton?.destroy();
        this._showDesktopButton = null;
        this._button?.destroy();
        this._button = null;
        this._panelLayout?.disable();
        this._panelLayout = null;
        if (this._themeClass)
            Main.panel.remove_style_class_name(this._themeClass);
        this._themeClass = null;
        if (this._panelColor) {
            for (const name of this._panelColor.classes)
                Main.panel.remove_style_class_name(name);
        }
        this._panelColor = null;
        this._unloadColorStylesheet();
    }

    // The colour goes in a generated stylesheet rather than the panel's
    // inline style, which the overview overwrites whenever it opens or closes
    _loadColorStylesheet([r, g, b, a]) {
        const css = `/* Generated by Arc Nova: the custom taskbar colour */
#panel.arcnova-custom-color.arcnova-fg-dark,
#panel.arcnova-custom-color.arcnova-fg-light,
.arcnova-secondary-panel.arcnova-custom-color.arcnova-fg-dark,
.arcnova-secondary-panel.arcnova-custom-color.arcnova-fg-light {
  background-color: rgba(${r}, ${g}, ${b}, ${a}) !important; }
`;
        const dir = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_cache_dir(), 'arc-nova']));
        try {
            dir.make_directory_with_parents(null);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                throw e;
        }
        // A new name per colour, since St caches stylesheets by file
        const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, css, -1).slice(0, 12);
        this._colorStylesheet = dir.get_child(`taskbar-${name}.css`);
        this._colorStylesheet.replace_contents(new TextEncoder().encode(css), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null);

        // GNOME builds a new theme when it switches light/dark styles; add
        // the stylesheet to that one too
        const context = St.ThemeContext.get_for_stage(global.stage);
        const load = () => {
            const theme = context.get_theme();
            if (!theme.get_custom_stylesheets().some(file => file.equal(this._colorStylesheet)))
                theme.load_stylesheet(this._colorStylesheet);
        };
        context.connectObject('changed', load, this);
        load();
    }

    _unloadColorStylesheet() {
        if (!this._colorStylesheet)
            return;
        const context = St.ThemeContext.get_for_stage(global.stage);
        context.disconnectObject(this);
        context.get_theme().unload_stylesheet(this._colorStylesheet);
        try {
            this._colorStylesheet.delete(null);
        } catch {}
        this._colorStylesheet = null;
    }

    _rebuildLayout() {
        this._destroyLayout();
        this._buildLayout();
    }

    // With a menu button on every monitor, open the one under the pointer;
    // otherwise move the primary menu over to that monitor.
    _toggleMenu() {
        const buttons = [this._button, ...this._secondaryPanels.map(panel => panel.button)];
        const openButton = buttons.find(button => button.menu.isOpen);
        if (openButton) {
            openButton.menu.close();
            return;
        }

        const monitorIndex = global.display.get_current_monitor();
        const panel = this._secondaryPanels.find(p => p.monitorIndex === monitorIndex);
        if (panel)
            panel.button.menu.open();
        else
            this._button.toggleOnPointerMonitor();
    }

    // Show Desktop, as on Windows: minimize every window on this workspace;
    // the next press, if nothing was opened since, brings them back.
    _toggleDesktop() {
        if (Main.overview.visible)
            Main.overview.hide();

        const workspace = global.workspace_manager.get_active_workspace();
        const visible = workspace.list_windows().filter(window =>
            !window.minimized && !window.is_skip_taskbar() && window.can_minimize() &&
            MINIMIZABLE_TYPES.includes(window.get_window_type()));
        if (visible.length) {
            // Bottom to top, so restoring keeps the stacking order
            this._desktopWindows = global.display.sort_windows_by_stacking(visible);
            for (const window of visible)
                window.minimize();
            return;
        }

        const alive = new Set(global.display.list_all_windows());
        const restore = (this._desktopWindows ?? [])
            .filter(window => alive.has(window) && window.minimized);
        this._desktopWindows = null;
        for (const window of restore)
            window.unminimize();
        if (restore.length)
            Main.activateWindow(restore[restore.length - 1]);
    }

    // Super opens the menu instead of the overview. The overview's own
    // overlay-key handler is blocked rather than disconnected so it can be
    // restored.
    _syncSuperKey() {
        this._restoreSuperKey();
        if (!this._settings.get_boolean('override-super-key'))
            return;

        const handlerId = GObject.signal_handler_find(global.display, {signalId: 'overlay-key'});
        if (handlerId) {
            GObject.signal_handler_block(global.display, handlerId);
            this._blockedOverlayHandlerId = handlerId;
        }
        global.display.connectObject('overlay-key', () => {
            if (Main.overview.visible)
                Main.overview.hide();
            else
                this._toggleMenu();
        }, this);
        // Let Super close the menu again while it holds the popup grab
        Main.wm.allowKeybinding('overlay-key', DEFAULT_OVERLAY_KEY_MODES | Shell.ActionMode.POPUP);
        this._superKeyOverridden = true;
    }

    _restoreSuperKey() {
        if (!this._superKeyOverridden)
            return;
        global.display.disconnectObject(this);
        if (this._blockedOverlayHandlerId) {
            GObject.signal_handler_unblock(global.display, this._blockedOverlayHandlerId);
            this._blockedOverlayHandlerId = 0;
        }
        Main.wm.allowKeybinding('overlay-key', DEFAULT_OVERLAY_KEY_MODES);
        this._superKeyOverridden = false;
    }
}
