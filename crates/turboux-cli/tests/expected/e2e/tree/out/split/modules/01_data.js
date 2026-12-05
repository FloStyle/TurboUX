
// Texts, glyphs and list data of the fictional demo game. French texts use escapes: the file stays ASCII.
var GLYPH = {
  Key_Q: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDQwIDQwIj48cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iMzgiIGhlaWdodD0iMzgiIHJ4PSI2IiBmaWxsPSIjMmEzMTNiIiBzdHJva2U9IiNhOWIxYmMiIHN0cm9rZS13aWR0aD0iMiIvPjx0ZXh0IHg9IjIwIiB5PSIyNyIgZm9udC1mYW1pbHk9IkFyaWFsLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTciIGZvbnQtd2VpZ2h0PSI3MDAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZpbGw9IiNmMmY0ZjciPlE8L3RleHQ+PC9zdmc+',
  Key_E: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDQwIDQwIj48cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iMzgiIGhlaWdodD0iMzgiIHJ4PSI2IiBmaWxsPSIjMmEzMTNiIiBzdHJva2U9IiNhOWIxYmMiIHN0cm9rZS13aWR0aD0iMiIvPjx0ZXh0IHg9IjIwIiB5PSIyNyIgZm9udC1mYW1pbHk9IkFyaWFsLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTciIGZvbnQtd2VpZ2h0PSI3MDAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZpbGw9IiNmMmY0ZjciPkU8L3RleHQ+PC9zdmc+',
  Key_Enter: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI3MiIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDcyIDQwIj48cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iNzAiIGhlaWdodD0iMzgiIHJ4PSI2IiBmaWxsPSIjMmEzMTNiIiBzdHJva2U9IiNhOWIxYmMiIHN0cm9rZS13aWR0aD0iMiIvPjx0ZXh0IHg9IjM2IiB5PSIyNyIgZm9udC1mYW1pbHk9IkFyaWFsLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTciIGZvbnQtd2VpZ2h0PSI3MDAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZpbGw9IiNmMmY0ZjciPkVudGVyPC90ZXh0Pjwvc3ZnPg==',
  Key_Esc: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1NiIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDU2IDQwIj48cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iNTQiIGhlaWdodD0iMzgiIHJ4PSI2IiBmaWxsPSIjMmEzMTNiIiBzdHJva2U9IiNhOWIxYmMiIHN0cm9rZS13aWR0aD0iMiIvPjx0ZXh0IHg9IjI4IiB5PSIyNyIgZm9udC1mYW1pbHk9IkFyaWFsLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTciIGZvbnQtd2VpZ2h0PSI3MDAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZpbGw9IiNmMmY0ZjciPkVzYzwvdGV4dD48L3N2Zz4=',
  Key_Left: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDQwIDQwIj48cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iMzgiIGhlaWdodD0iMzgiIHJ4PSI2IiBmaWxsPSIjMmEzMTNiIiBzdHJva2U9IiNhOWIxYmMiIHN0cm9rZS13aWR0aD0iMiIvPjx0ZXh0IHg9IjIwIiB5PSIyNyIgZm9udC1mYW1pbHk9IkFyaWFsLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTciIGZvbnQtd2VpZ2h0PSI3MDAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZpbGw9IiNmMmY0ZjciPiZsdDs8L3RleHQ+PC9zdmc+',
  Key_Right: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDQwIDQwIj48cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iMzgiIGhlaWdodD0iMzgiIHJ4PSI2IiBmaWxsPSIjMmEzMTNiIiBzdHJva2U9IiNhOWIxYmMiIHN0cm9rZS13aWR0aD0iMiIvPjx0ZXh0IHg9IjIwIiB5PSIyNyIgZm9udC1mYW1pbHk9IkFyaWFsLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTciIGZvbnQtd2VpZ2h0PSI3MDAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZpbGw9IiNmMmY0ZjciPiZndDs8L3RleHQ+PC9zdmc+',
  Key_Any: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1NiIgaGVpZ2h0PSI0MCIgdmlld0JveD0iMCAwIDU2IDQwIj48cmVjdCB4PSIxIiB5PSIxIiB3aWR0aD0iNTQiIGhlaWdodD0iMzgiIHJ4PSI2IiBmaWxsPSIjMmEzMTNiIiBzdHJva2U9IiNhOWIxYmMiIHN0cm9rZS13aWR0aD0iMiIvPjx0ZXh0IHg9IjI4IiB5PSIyNyIgZm9udC1mYW1pbHk9IkFyaWFsLHNhbnMtc2VyaWYiIGZvbnQtc2l6ZT0iMTciIGZvbnQtd2VpZ2h0PSI3MDAiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZpbGw9IiNmMmY0ZjciPkFueTwvdGV4dD48L3N2Zz4=',
};
var TEXT = {
  en: { start: 'Press any key', play: 'Play', collection: 'Collection', settings: 'Settings', quit: 'Quit',
    newsTitle: 'Season of Lanterns', newsText: 'A new set of routes and rewards is open. Visit the collection to see what is new.',
    build: 'Build 0.4.2', region: 'Region West', items: 'Items', badges: 'Badges', records: 'Records', owned: 'owned',
    master: 'Master volume', music: 'Music volume', subtitles: 'Subtitles', language: 'Language', reset: 'Reset settings',
    on: 'On', off: 'Off', langName: 'English', select: 'Select', back: 'Back', tabs: 'Tabs', change: 'Change', confirm: 'Confirm', cancel: 'Cancel', startKey: 'Start',
    quitTitle: 'Quit the game?', quitText: 'Unsaved progress on this route is lost.', resetTitle: 'Reset settings?', resetText: 'All settings go back to their default values.',
    yes: 'Yes', no: 'No', home: 'Home' },
  fr: { start: 'Appuyez sur une touche', play: 'Jouer', collection: 'Collection', settings: 'Param\u00e8tres', quit: 'Quitter',
    newsTitle: 'Saison des Lanternes', newsText: 'De nouvelles routes et r\u00e9compenses sont ouvertes. Visitez la collection pour voir les nouveaut\u00e9s.',
    build: 'Version 0.4.2', region: 'R\u00e9gion Ouest', items: 'Objets', badges: 'Insignes', records: 'Records', owned: 'poss\u00e9d\u00e9s',
    master: 'Volume principal', music: 'Volume musique', subtitles: 'Sous-titres', language: 'Langue', reset: 'R\u00e9initialiser',
    on: 'Oui', off: 'Non', langName: 'Fran\u00e7ais', select: 'Choisir', back: 'Retour', tabs: 'Onglets', change: 'Modifier', confirm: 'Valider', cancel: 'Annuler', startKey: 'Commencer',
    quitTitle: 'Quitter le jeu ?', quitText: 'La progression non sauvegard\u00e9e sur cette route est perdue.', resetTitle: 'R\u00e9initialiser ?', resetText: 'Tous les param\u00e8tres reprennent leur valeur par d\u00e9faut.',
    yes: 'Oui', no: 'Non', home: 'Accueil' }
};
var TABS = ['items', 'badges', 'records'];
var LIST = {
  items: [ { name: 'Lantern Gem', icon: 'img/items/gem.svg' }, { name: 'Road Shield', icon: 'img/items/shield.svg' }, { name: 'Spark Bolt', icon: 'img/items/bolt.svg' },
           { name: 'Night Gem', icon: 'img/items/gem.svg' }, { name: 'Hill Shield', icon: 'img/items/shield.svg' }, { name: 'Storm Bolt', icon: 'img/items/bolt.svg' } ],
  badges: [ { name: 'First Route', icon: 'img/badges/star.svg' }, { name: 'Ten Routes', icon: 'img/badges/star.svg' }, { name: 'All Lanterns', icon: 'img/badges/star.svg' } ],
  records: [ { name: 'Best time', value: '04:12' }, { name: 'Routes', value: '27' }, { name: 'Lanterns', value: '133' } ]
};
