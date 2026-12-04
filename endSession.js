'use strict';

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

const COUNTDOWN_SECONDS = 60;

// gnome-session calls that skip its own prompt; the session still asks
// apps to save and honours inhibitors (unsaved documents and the like)
const SESSION_CALLS = {
    logout: ['Logout', new GLib.Variant('(u)', [1])],
    'power-off': ['RequestShutdown', null],
    restart: ['RequestReboot', null],
};

const PROMPTS = {
    logout: {
        title: 'Log Out',
        description: seconds => `You will be logged out automatically in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`,
        buttons: [['Log Out', 'logout']],
    },
    'power-off': {
        title: 'Power Off',
        description: seconds => `The system will power off automatically in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`,
        buttons: [['Restart', 'restart'], ['Power Off', 'power-off']],
    },
    restart: {
        title: 'Restart',
        description: seconds => `The system will restart automatically in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`,
        buttons: [['Restart', 'restart']],
    },
};

function endSession(action) {
    const [method, parameters] = SESSION_CALLS[action];
    Gio.DBus.session.call(
        'org.gnome.SessionManager', '/org/gnome/SessionManager', 'org.gnome.SessionManager',
        method, parameters, null, Gio.DBusCallFlags.NONE, -1, null,
        (connection, result) => {
            try {
                connection.call_finish(result);
            } catch (e) {
                console.error(`Arc Nova: ${method} failed: ${e.message}`);
            }
        });
}

// Confirmation with a countdown that ticks every second (GNOME's own dialog
// only updates every ten). The last button is the default and runs when the
// countdown ends.
export const EndSessionPrompt = GObject.registerClass({
    GTypeName: 'ArcNovaEndSessionPrompt',
}, class EndSessionPrompt extends ModalDialog.ModalDialog {
    _init(action) {
        super._init({styleClass: 'end-session-dialog'});
        this._prompt = PROMPTS[action];
        this._content = new Dialog.MessageDialogContent({title: this._prompt.title});
        this.contentLayout.add_child(this._content);

        const [, defaultAction] = this._prompt.buttons.at(-1);
        this.setButtons([
            {label: 'Cancel', action: () => this.close(), key: Clutter.KEY_Escape},
            ...this._prompt.buttons.map(([label, buttonAction]) => ({
                label,
                action: () => this._confirm(buttonAction),
                default: buttonAction === defaultAction,
            })),
        ]);
        this._defaultAction = defaultAction;
        this.connect('destroy', () => this._stopTimer());
    }

    open() {
        if (!super.open())
            return false;
        const start = GLib.get_monotonic_time();
        this._update(COUNTDOWN_SECONDS);
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            const left = COUNTDOWN_SECONDS - Math.floor((GLib.get_monotonic_time() - start) / 1e6);
            if (left > 0) {
                this._update(left);
                return GLib.SOURCE_CONTINUE;
            }
            this._timerId = 0;
            this._confirm(this._defaultAction);
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }

    close() {
        this._stopTimer();
        super.close();
    }

    _update(seconds) {
        this._content.description = this._prompt.description(seconds);
    }

    _confirm(action) {
        this.close();
        endSession(action);
    }

    _stopTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
    }
});
