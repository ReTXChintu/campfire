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

/// The languages a viewer can say they watch in (backend lib/taste.ts): Home's language sections,
/// and English, which has none of its own.
const tasteLanguages = <BrowseLink>[(id: 'english', label: 'English'), ...browseLanguages];

/// The streaming services a viewer can say they have: Explore's (backend EXPLORE_SERVICES).
const tasteServices = <({int id, String label})>[
  (id: 8, label: 'Netflix'),
  (id: 119, label: 'Prime Video'),
  (id: 2336, label: 'JioHotstar'),
  (id: 350, label: 'Apple TV'),
  (id: 232, label: 'Zee5'),
  (id: 237, label: 'Sony Liv'),
  (id: 283, label: 'Crunchyroll'),
];

/// What a viewer picked as their taste (backend lib/taste.ts, `PUT /auth/me/taste`): genre and
/// language ids from the lists above, services by TMDb provider id. It orders Home's sections, starts
/// For you and sets Explore's service filter.
class Taste {
  final List<String> genres;
  final List<String> languages;
  final List<int> services;

  /// When it was saved; null for one not saved yet.
  final String? at;

  const Taste({this.genres = const [], this.languages = const [], this.services = const [], this.at});

  static const none = Taste();

  bool get isEmpty => genres.isEmpty && languages.isEmpty && services.isEmpty;

  static Taste? tryParse(Object? json) {
    if (json is! Map) return null;
    List<T> list<T>(Object? v) => [for (final e in (v is List ? v : const [])) if (e is T) e];
    return Taste(
      genres: list<String>(json['genres']),
      languages: list<String>(json['languages']),
      services: [for (final n in list<num>(json['services'])) n.toInt()],
      at: json['at'] as String?,
    );
  }

  Map<String, Object> toJson() => {'genres': genres, 'languages': languages, 'services': services};

  /// "Thriller, Korean, Netflix and 2 more" — for a settings row.
  String summary() {
    String label(List<BrowseLink> from, String id) => from.firstWhere((l) => l.id == id, orElse: () => (id: id, label: id)).label;
    final names = [
      for (final g in genres) label(browseGenres, g),
      for (final l in languages) label(tasteLanguages, l),
      for (final s in services) tasteServices.firstWhere((t) => t.id == s, orElse: () => (id: s, label: '$s')).label,
    ];
    if (names.isEmpty) return 'Nothing picked yet';
    return names.length <= 3 ? names.join(', ') : '${names.take(3).join(', ')} and ${names.length - 3} more';
  }
}
