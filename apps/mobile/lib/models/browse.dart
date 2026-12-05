/// Ways into Home's sections without a title in mind: its genre, language and mood sections
/// (backend lib/feed.ts ids), as search shows them before anything is typed. Keep in step with the
/// web's apps/frontend/src/lib/browse.ts.
typedef BrowseLink = ({String id, String label});

const browseGenres = <BrowseLink>[
  (id: 'action', label: 'Action'),
  (id: 'comedy', label: 'Comedy'),
  (id: 'thriller', label: 'Thriller'),
  (id: 'crime', label: 'Crime'),
  (id: 'scifi', label: 'Sci-fi & fantasy'),
  (id: 'romance', label: 'Romance'),
  (id: 'horror', label: 'Horror'),
  (id: 'drama', label: 'Drama'),
  (id: 'mystery', label: 'Mystery'),
  (id: 'family', label: 'Family'),
  (id: 'animation', label: 'Animation'),
  (id: 'documentary', label: 'Documentary'),
  (id: 'war', label: 'War & history'),
];

const browseLanguages = <BrowseLink>[
  (id: 'hindi', label: 'Hindi'),
  (id: 'south', label: 'Telugu, Tamil & more'),
  (id: 'korean', label: 'Korean'),
  (id: 'anime', label: 'Anime'),
  (id: 'spanish', label: 'Spanish'),
];

const browseMoods = <BrowseLink>[
  (id: 'acclaimed', label: 'Critically acclaimed'),
  (id: 'gems', label: 'Hidden gems'),
  (id: 'short', label: 'Under 90 minutes'),
  (id: 'mini', label: 'Binge in a weekend'),
  (id: 'cinemas', label: 'In cinemas'),
  (id: 'coming', label: 'Coming soon'),
];
