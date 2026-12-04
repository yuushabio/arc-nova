'use strict';

// Shared by extension.js and prefs.js; each non-default id has a matching
// .arcnova-theme-<id> block in stylesheet.css and media/wallpapers/<id>.jpg.
//
// A theme also restyles the desktop: `icons` lists icon themes in order of
// preference (the first installed one is used), `gtk` is the GTK 3 theme and
// `accent` a GNOME accent colour. `clockText` is the desktop clock's text
// colour that reads best on the wallpaper's top corners.
export const THEMES = [
    {id: 'default', name: 'System (Shell Theme)'},
    {
        id: 'arc-dark', name: 'Arc Dark', wallpaper: 'Dusk Ridge',
        dark: true, accent: 'blue', gtk: 'Yaru-blue-dark',
        icons: ['Papirus-Dark', 'Yaru-blue-dark'],
        clockText: 'light',
    },
    {
        id: 'arc-light', name: 'Arc Light', wallpaper: 'Pastel Peaks',
        dark: false, accent: 'purple', gtk: 'Yaru-purple',
        icons: ['Papirus', 'Yaru-purple'],
        clockText: 'dark',
    },
    {
        id: 'midnight', name: 'Midnight', wallpaper: 'Aurora',
        dark: true, accent: 'teal', gtk: 'Yaru-prussiangreen-dark',
        icons: ['Papirus-Dark', 'Yaru-prussiangreen-dark'],
        clockText: 'light',
    },
    {
        id: 'ocean', name: 'Ocean', wallpaper: 'Deep Current',
        dark: true, accent: 'blue', gtk: 'Yaru-blue-dark',
        icons: ['Numix-Circle', 'Yaru-blue-dark'],
        clockText: 'dark',
    },
    {
        id: 'forest', name: 'Forest', wallpaper: 'Misty Pines',
        dark: true, accent: 'green', gtk: 'Yaru-sage-dark',
        icons: ['Papirus-Dark', 'Yaru-sage-dark'],
        clockText: 'dark',
    },
    {
        id: 'rose', name: 'Rose', wallpaper: 'Rose Dunes',
        dark: false, accent: 'pink', gtk: 'Yaru-magenta',
        icons: ['Numix-Circle-Light', 'Numix-Circle', 'Yaru-magenta'],
        clockText: 'dark',
    },
    {
        id: 'high-contrast', name: 'High Contrast', wallpaper: 'Signal',
        dark: true, accent: 'yellow', gtk: 'Yaru-yellow-dark',
        icons: ['Papirus-Dark', 'Yaru-yellow-dark'],
        clockText: 'light',
    },
];
