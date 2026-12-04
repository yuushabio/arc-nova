'use strict';

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const MARGIN = 48;
const TIME_SIZE = 96;
const DATE_SIZE = 24;

// The time with the date underneath, drawn on the desktop (above the
// wallpaper, below windows) of each monitor. Display only: it takes no clicks.
export class DesktopClock {
    // monitors: indexes to show on; position: 'top-right', 'top-left',
    // 'bottom-right', 'bottom-left' or 'center'; tone: 'light' or 'dark' text;
    // scale: 0.5-2
    constructor({monitors, position, tone, scale}) {
        this._position = position;
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._wallClock = new GnomeDesktop.WallClock();

        const right = position.endsWith('right');
        this._widgets = monitors.map(monitorIndex => {
            const widget = new St.BoxLayout({
                style_class: `arcnova-desktop-clock arcnova-desktop-clock-${tone}`,
                orientation: Clutter.Orientation.VERTICAL,
                reactive: false,
            });
            const align = position === 'center' ? Clutter.ActorAlign.CENTER
                : right ? Clutter.ActorAlign.END : Clutter.ActorAlign.START;
            widget.timeLabel = new St.Label({
                style_class: 'arcnova-desktop-clock-time',
                style: `font-size: ${Math.round(TIME_SIZE * scale)}px;`,
                x_align: align,
            });
            widget.dateLabel = new St.Label({
                style_class: 'arcnova-desktop-clock-date',
                style: `font-size: ${Math.round(DATE_SIZE * scale)}px;`,
                x_align: align,
            });
            widget.add_child(widget.timeLabel);
            widget.add_child(widget.dateLabel);
            widget.monitorIndex = monitorIndex;
            widget.connect('notify::allocation', () => this._place(widget));
            Main.layoutManager._backgroundGroup.add_child(widget);
            return widget;
        });

        this._wallClock.connectObject('notify::clock', () => this._update(), this);
        this._interfaceSettings.connectObject('changed::clock-format', () => this._update(), this);
        // The taskbar and other monitors' bars change the work areas
        global.display.connectObject('workareas-changed', () => this._placeAll(), this);
        this._update();
    }

    _update() {
        const now = GLib.DateTime.new_now_local();
        const twelveHour = this._interfaceSettings.get_string('clock-format') === '12h';
        const time = now.format(twelveHour ? '%-l:%M %p' : '%H:%M');
        const date = now.format('%A, %-d %B');
        for (const widget of this._widgets) {
            widget.timeLabel.text = time;
            widget.dateLabel.text = date;
        }
    }

    _placeAll() {
        for (const widget of this._widgets)
            this._place(widget);
    }

    // Inside the monitor's work area, so it never sits under the taskbar
    _place(widget) {
        if (widget.monitorIndex >= Main.layoutManager.monitors.length)
            return;
        const area = Main.layoutManager.getWorkAreaForMonitor(widget.monitorIndex);
        const [width, height] = [widget.width, widget.height];
        let x, y;
        if (this._position === 'center') {
            x = area.x + (area.width - width) / 2;
            y = area.y + (area.height - height) / 2;
        } else {
            x = this._position.endsWith('right')
                ? area.x + area.width - width - MARGIN : area.x + MARGIN;
            y = this._position.startsWith('bottom')
                ? area.y + area.height - height - MARGIN : area.y + MARGIN;
        }
        x = Math.round(x);
        y = Math.round(y);
        // Moving changes the allocation, which calls this again
        if (widget.x !== x || widget.y !== y)
            widget.set_position(x, y);
    }

    destroy() {
        this._wallClock.disconnectObject(this);
        this._wallClock = null;
        this._interfaceSettings.disconnectObject(this);
        global.display.disconnectObject(this);
        for (const widget of this._widgets)
            widget.destroy();
        this._widgets = [];
    }
}
