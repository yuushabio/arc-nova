'use strict';

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Desktop settings a theme changes, and the backup taken before the first
// change so "Restore" can put them back.
const KEYS = [
    ['org.gnome.desktop.interface', 'icon-theme'],
    ['org.gnome.desktop.interface', 'gtk-theme'],
    ['org.gnome.desktop.interface', 'accent-color'],
    ['org.gnome.desktop.interface', 'color-scheme'],
    ['org.gnome.desktop.background', 'picture-uri'],
    ['org.gnome.desktop.background', 'picture-uri-dark'],
    ['org.gnome.desktop.background', 'picture-options'],
    ['org.gnome.desktop.screensaver', 'picture-uri'],
];

function iconThemeDirs() {
    return [
        GLib.build_filenamev([GLib.get_user_data_dir(), 'icons']),
        GLib.build_filenamev([GLib.get_home_dir(), '.icons']),
        ...GLib.get_system_data_dirs().map(dir => GLib.build_filenamev([dir, 'icons'])),
    ];
}

export function isIconThemeInstalled(name) {
    return iconThemeDirs().some(dir =>
        GLib.file_test(GLib.build_filenamev([dir, name, 'index.theme']), GLib.FileTest.EXISTS));
}

function isGtkThemeInstalled(name) {
    const dirs = [
        GLib.build_filenamev([GLib.get_user_data_dir(), 'themes']),
        GLib.build_filenamev([GLib.get_home_dir(), '.themes']),
        ...GLib.get_system_data_dirs().map(dir => GLib.build_filenamev([dir, 'themes'])),
    ];
    return dirs.some(dir => GLib.file_test(GLib.build_filenamev([dir, name]), GLib.FileTest.IS_DIR));
}

export function pickIconTheme(theme) {
    return theme.icons?.find(isIconThemeInstalled) ?? null;
}

function settingsFor(schemaId) {
    const source = Gio.SettingsSchemaSource.get_default();
    return source.lookup(schemaId, true) ? new Gio.Settings({schema_id: schemaId}) : null;
}

function hasKey(settings, key) {
    return settings?.settings_schema.has_key(key);
}

function backup(extensionSettings) {
    if (extensionSettings.get_string('saved-desktop-look'))
        return;
    const saved = {};
    for (const [schemaId, key] of KEYS) {
        const settings = settingsFor(schemaId);
        if (hasKey(settings, key))
            saved[`${schemaId}/${key}`] = settings.get_value(key).print(true);
    }
    extensionSettings.set_string('saved-desktop-look', JSON.stringify(saved));
}

// Copies the wallpaper out of the extension so it survives uninstalling it.
function installWallpaper(extensionPath, themeId) {
    const source = Gio.File.new_for_path(`${extensionPath}/media/wallpapers/${themeId}.jpg`);
    const dir = Gio.File.new_for_path(
        GLib.build_filenamev([GLib.get_user_data_dir(), 'backgrounds', 'arc-nova']));
    try {
        dir.make_directory_with_parents(null);
    } catch (e) {
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            throw e;
    }
    const target = dir.get_child(`${themeId}.jpg`);
    source.copy(target, Gio.FileCopyFlags.OVERWRITE, null, null);
    return target.get_uri();
}

export function applyDesktopLook(extensionSettings, extensionPath, theme) {
    if (!theme.wallpaper)
        return;
    backup(extensionSettings);

    const iface = settingsFor('org.gnome.desktop.interface');
    const iconTheme = pickIconTheme(theme);
    if (iconTheme)
        iface.set_string('icon-theme', iconTheme);
    if (isGtkThemeInstalled(theme.gtk))
        iface.set_string('gtk-theme', theme.gtk);
    if (hasKey(iface, 'accent-color'))
        iface.set_string('accent-color', theme.accent);
    iface.set_string('color-scheme', theme.dark ? 'prefer-dark' : 'default');

    const uri = installWallpaper(extensionPath, theme.id);
    const background = settingsFor('org.gnome.desktop.background');
    background.set_string('picture-uri', uri);
    background.set_string('picture-uri-dark', uri);
    background.set_string('picture-options', 'zoom');
    const screensaver = settingsFor('org.gnome.desktop.screensaver');
    if (hasKey(screensaver, 'picture-uri'))
        screensaver.set_string('picture-uri', uri);
}

export function hasSavedDesktopLook(extensionSettings) {
    return extensionSettings.get_string('saved-desktop-look') !== '';
}

export function restoreDesktopLook(extensionSettings) {
    const json = extensionSettings.get_string('saved-desktop-look');
    if (!json)
        return;
    const saved = JSON.parse(json);
    for (const [schemaId, key] of KEYS) {
        const value = saved[`${schemaId}/${key}`];
        const settings = settingsFor(schemaId);
        if (value !== undefined && hasKey(settings, key))
            settings.set_value(key, GLib.Variant.parse(null, value, null, null));
    }
    extensionSettings.set_string('saved-desktop-look', '');
}
