/**
 * scripts/finAnnee2026.ts — PLAYLISTS DE FIN D'ANNÉE 2026.
 *
 * Demande de Thomas (19/12/2026) : « travaille sur des playlists pour la fin
 * d'année — année 2026 — playlist spéciale happy new year ».
 *
 *   Année 2026 🇫🇷🌍 / — International 🌍 / — FR 🇫🇷   (catégorie Époques, à la
 *       suite des trios 2024 et 2025)
 *   Happy New Year — Réveillon 🇫🇷🌍                   (catégorie Spécial, après Noël)
 *
 * D'OÙ VIENNENT LES TITRES
 *   Année 2026 : des bilans de l'année publiés par Apple Music dans la boutique
 *   française (meilleurs titres France et international, Top Shazam, Top
 *   radio, tubes du moment…). Chaque piste a son identifiant Apple par
 *   construction : rien à rattacher. Un titre présent dans plusieurs bilans
 *   est un tube ; présent dans un seul, il est pour connaisseurs — c'est ce
 *   qui fixe le niveau.
 *   Happy New Year : une liste écrite à la main (ci-dessous), recherchée titre
 *   par titre dans la boutique française, complétée par les deux playlists de
 *   réveillon d'Apple Music.
 *
 * TROIS TEMPS, POUR QUE RIEN NE SOIT ÉCRIT SANS AVOIR ÉTÉ RELU
 *   --collecte=<fichier>   interroge Apple, écrit ce qu'il répond. Ne touche
 *                          pas à la base.
 *   (relecture)            le plan retenu est écrit dans
 *                          scripts/data/finAnnee2026.json
 *   (sans option)          relit le plan, relit chaque identifiant dans la
 *                          boutique française (titre, artiste, pochette), et
 *                          affiche ce qui serait écrit. --detail liste tout.
 *   --ecrire               écrit. Rejouable : les playlists sont retrouvées par
 *                          leur slug, leurs pistes remplacées.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient, type Level } from '@prisma/client';
import { config } from 'dotenv';
import { getAppleDeveloperToken, isAppleMusicConfigured } from '../src/lib/appleDeveloperToken.js';

config();
const STOREFRONT = 'fr';
const ICI = dirname(fileURLToPath(import.meta.url));
const PLAN = join(ICI, 'data', 'finAnnee2026.json');

/** Bilans 2026 d'Apple Music (boutique FR). */
const BILANS_2026: Record<string, string> = {
  france: 'pl.6b22e7ef640141448528606c483bd117', // Les meilleurs titres de 2026 : France
  international: 'pl.1b3ee59190e3494db8306f4f53316ef0', // … : international
  tubes: 'pl.27f88e5d6448461cae924a4a8d08ac52', // Tubes du moment : le meilleur de 2026
  hitsFr: 'pl.7b8a8542ec424252aa36daf958363987', // Hits français : le meilleur de 2026
  shazam: 'pl.74fa4758f5f44d91824a43ce3ba52c42', // Top 100 2026 : Shazam
  radio: 'pl.c415ebf9e8df48f09eb5903521c93e22', // Top radio 2026 : tous les genres
  viraux: 'pl.1b63081ce8674dd681aaafacef04876c', // Hits viraux : le meilleur de 2026
  meilleurs: 'pl.d398088b5b114e038297c05d152ba1e4', // Meilleurs titres de 2026
  pop: 'pl.095674e8aa794e8bb39a175d0274f1d3', // Actus Pop : le meilleur de 2026
  dance: 'pl.ec8f57f4a2a54f7a8c839a9125aed789', // danceXL : le meilleur de 2026
  rapFr: 'pl.29ed2ef0a6df4740b8f643b36cccdc8a', // LE CODE : le meilleur de 2026
  sing: 'pl.cc6f5cd6ed56431d8128126e51d2abbe', // Top 100 2026 : Sing
};
/** Playlists de réveillon d'Apple Music (boutique FR). */
const REVEILLON: Record<string, string> = {
  reveillon: 'pl.aa7d95d6eb4f45d3879bd7ca1ea515ff', // Réveillon du nouvel an
  fete: 'pl.e3efbb43ec894c6899232b0122f68e6a', // Fête du nouvel an
};

/**
 * Happy New Year — la liste écrite à la main : [artiste, titre, niveau].
 * E = toute la salle trouve · M = il faut un peu d'oreille · X = connaisseurs.
 * Trois familles : les chansons qui PARLENT du nouvel an (bonne année, minuit,
 * compte à rebours, champagne), les hymnes de fête, et les classiques de
 * réveillon à la française.
 */
const NOUVEL_AN: Array<[string, string, 'E' | 'M' | 'X']> = [
  // — Le nouvel an, dit dans la chanson
  ['ABBA', 'Happy New Year', 'E'],
  ['Europe', 'The Final Countdown', 'E'],
  ['U2', "New Year's Day", 'M'],
  ['Prince', '1999', 'M'],
  ['Claude François', 'Cette année-là', 'E'],
  ['Yannick', 'Ces soirées-là', 'E'],
  ['Taylor Swift', "New Year's Day", 'X'],
  ['Mariah Carey', 'Auld Lang Syne', 'X'],
  ['Ella Fitzgerald', "What Are You Doing New Year's Eve?", 'X'],
  ['The Zombies', 'This Will Be Our Year', 'X'],
  ['Death Cab for Cutie', 'The New Year', 'X'],
  ['Counting Crows', 'A Long December', 'X'],
  ['Otis Redding & Carla Thomas', "New Year's Resolution", 'X'],
  ['Eagles', 'Funky New Year', 'X'],
  ['Nina Simone', 'Feeling Good', 'M'],
  ['Semisonic', 'Closing Time', 'X'],
  ['ABBA', 'Gimme! Gimme! Gimme! (A Man After Midnight)', 'E'],
  ['Images', 'Les démons de minuit', 'E'],
  ['M83', 'Midnight City', 'M'],
  ['Wilson Pickett', 'In the Midnight Hour', 'X'],
  ['Oasis', 'Champagne Supernova', 'M'],
  ['Jacques Higelin', 'Champagne', 'X'],
  ['Katy Perry', 'Firework', 'E'],
  ['Beyoncé', 'Countdown', 'X'],
  ['Alphaville', 'Forever Young', 'M'],
  ['fun.', 'We Are Young', 'M'],
  ['Bénabar', 'Le dîner', 'M'],
  ['Juliette Armanet', 'Le dernier jour du disco', 'M'],
  // — Les hymnes de fête
  ['Kool & The Gang', 'Celebration', 'E'],
  ['The Black Eyed Peas', 'I Gotta Feeling', 'E'],
  ['P!nk', 'Raise Your Glass', 'M'],
  ['Rihanna', 'Cheers (Drink to That)', 'X'],
  ['Madonna', 'Holiday', 'M'],
  ['Madonna', 'Celebration', 'X'],
  ['Earth, Wind & Fire', 'September', 'E'],
  ['Earth, Wind & Fire', "Let's Groove", 'M'],
  ['Earth, Wind & Fire', 'Boogie Wonderland', 'M'],
  ['Lionel Richie', 'All Night Long (All Night)', 'E'],
  ['Whitney Houston', 'I Wanna Dance with Somebody (Who Loves Me)', 'E'],
  ['Queen', "Don't Stop Me Now", 'E'],
  ['Daft Punk', 'One More Time', 'E'],
  ['Daft Punk', 'Get Lucky', 'E'],
  ['Daft Punk', 'Around the World', 'M'],
  ['Mark Ronson', 'Uptown Funk', 'E'],
  ['Bruno Mars', '24K Magic', 'M'],
  ['Pitbull', 'Time of Our Lives', 'M'],
  ['Pitbull', 'Give Me Everything', 'M'],
  ['LMFAO', 'Party Rock Anthem', 'E'],
  ['USHER', 'Yeah!', 'E'],
  ['Cyndi Lauper', 'Girls Just Want to Have Fun', 'E'],
  ['Wham!', 'Wake Me Up Before You Go-Go', 'E'],
  ['Bee Gees', "Stayin' Alive", 'E'],
  ['Bee Gees', 'Night Fever', 'M'],
  ['Bee Gees', 'You Should Be Dancing', 'M'],
  ['Gloria Gaynor', 'I Will Survive', 'E'],
  ['Village People', 'Y.M.C.A.', 'E'],
  ['Boney M.', 'Daddy Cool', 'E'],
  ['Boney M.', 'Rasputin', 'E'],
  ['Donna Summer', 'Hot Stuff', 'E'],
  ['Donna Summer', 'Last Dance', 'X'],
  ['Michael Jackson', "Don't Stop 'Til You Get Enough", 'E'],
  ['Michael Jackson', 'Billie Jean', 'E'],
  ['CHIC', 'Le Freak', 'E'],
  ['Sister Sledge', 'We Are Family', 'M'],
  ['The Weather Girls', "It's Raining Men", 'E'],
  ['Dexys Midnight Runners', 'Come On Eileen', 'M'],
  ['Bon Jovi', "Livin' On a Prayer", 'E'],
  ['Journey', "Don't Stop Believin'", 'E'],
  ['Robbie Williams', 'Let Me Entertain You', 'M'],
  ['Robbie Williams', 'Rock DJ', 'M'],
  ['Kylie Minogue', "Can't Get You Out of My Head", 'E'],
  ['Avicii', 'Wake Me Up', 'E'],
  ['Avicii', 'The Nights', 'M'],
  ['David Guetta', 'Titanium', 'E'],
  ['David Guetta', 'When Love Takes Over', 'M'],
  ['David Guetta', 'Memories', 'M'],
  ['Kungs', 'This Girl', 'E'],
  ['Calvin Harris', 'Feel So Close', 'M'],
  ['Calvin Harris', 'One Kiss', 'M'],
  ['Dua Lipa', "Don't Start Now", 'E'],
  ['Dua Lipa', 'Levitating', 'E'],
  ['The Weeknd', 'Blinding Lights', 'E'],
  ['Miley Cyrus', 'Party In the U.S.A.', 'M'],
  ['Lady Gaga', 'Just Dance', 'E'],
  ['Lady Gaga', 'Poker Face', 'E'],
  ['Beyoncé', 'Single Ladies (Put a Ring on It)', 'E'],
  ['Beyoncé', 'Crazy In Love', 'E'],
  ['Outkast', 'Hey Ya!', 'E'],
  ['Pharrell Williams', 'Happy', 'E'],
  ['Justin Timberlake', "CAN'T STOP THE FEELING!", 'E'],
  ['Shakira', 'Waka Waka (This Time for Africa)', 'E'],
  ['Shakira', "Hips Don't Lie", 'E'],
  ['Ricky Martin', "Livin' la Vida Loca", 'E'],
  ['Los Del Rio', 'Macarena', 'E'],
  ['Las Ketchup', 'The Ketchup Song (Aserejé)', 'E'],
  ['Fergie', 'A Little Party Never Killed Nobody (All We Got)', 'X'],
  ['Kesha', 'TiK ToK', 'M'],
  ['Jennifer Lopez', 'On the Floor', 'M'],
  ['Jennifer Lopez', "Let's Get Loud", 'M'],
  ['P!nk', 'Get the Party Started', 'M'],
  ['The Black Eyed Peas', 'Pump It', 'M'],
  ['Flo Rida', 'Good Feeling', 'M'],
  ['Macklemore & Ryan Lewis', "Can't Hold Us", 'M'],
  ['Imagine Dragons', 'On Top of the World', 'X'],
  ['Coldplay', 'A Sky Full of Stars', 'M'],
  ['Coldplay', 'Viva la Vida', 'E'],
  ['ABBA', 'Dancing Queen', 'E'],
  ['KISS', "I Was Made for Lovin' You", 'E'],
  ['Rihanna', "Don't Stop the Music", 'E'],
  ['Rihanna', 'We Found Love', 'E'],
  ['Bill Medley & Jennifer Warnes', "(I've Had) The Time of My Life", 'E'],
  ['Tina Turner', 'The Best', 'E'],
  ['Gala', 'Freed from Desire', 'E'],
  ['Corona', 'The Rhythm of the Night', 'E'],
  ['Haddaway', 'What Is Love', 'E'],
  ['Eiffel 65', 'Blue (Da Ba Dee)', 'E'],
  ['Vengaboys', 'We Like to Party! (The Vengabus)', 'M'],
  ['2 Unlimited', 'No Limit', 'M'],
  ['O-Zone', 'Dragostea Din Tei', 'E'],
  ['PSY', 'Gangnam Style', 'E'],
  ['Luis Fonsi', 'Despacito', 'E'],
  ['Enrique Iglesias', 'Bailando', 'M'],
  ['Gipsy Kings', 'Bamboléo', 'E'],
  ['Los Lobos', 'La Bamba', 'E'],
  ['Kaoma', 'Lambada', 'E'],
  ['Bob Sinclar', 'Love Generation', 'E'],
  ['Bob Sinclar', 'World, Hold On (Children of the Sky)', 'M'],
  ['Martin Solveig', 'Hello', 'M'],
  ['Modjo', 'Lady (Hear Me Tonight)', 'M'],
  ['Stardust', 'Music Sounds Better With You', 'M'],
  ['MIKA', 'Relax, Take It Easy', 'E'],
  ['Ofenbach', 'Be Mine', 'X'],
  ['Cerrone', 'Supernature', 'X'],
  // — Le réveillon à la française
  ['Patrick Sébastien', 'Les sardines', 'E'],
  ['Patrick Sébastien', 'Tourner les serviettes', 'E'],
  ['La Compagnie Créole', 'Le bal masqué', 'E'],
  ['La Compagnie Créole', "C'est bon pour le moral", 'E'],
  ['La Compagnie Créole', 'Ça fait rire les oiseaux', 'E'],
  ['Gilbert Montagné', 'Les sunlights des tropiques', 'E'],
  ['Gilbert Montagné', "On va s'aimer", 'E'],
  ['Début de Soirée', 'Nuit de folie', 'E'],
  ['Claude François', 'Alexandrie Alexandra', 'E'],
  ['Claude François', 'Magnolias for Ever', 'M'],
  ['Dalida', 'Laissez-moi danser (Monday Tuesday)', 'E'],
  ['Joe Dassin', 'Les Champs-Élysées', 'E'],
  ['Michel Sardou', 'Les lacs du Connemara', 'E'],
  ['La Bande à Basile', 'La chenille', 'E'],
  ['Licence IV', "Viens boire un p'tit coup à la maison", 'E'],
  ['Carlos', 'Big bisou', 'M'],
  ['Émile et Images', "Jusqu'au bout de la nuit", 'M'],
  ['Jean-Jacques Goldman', 'Quand la musique est bonne', 'E'],
  ['Indochine', "L'aventurier", 'E'],
  ['Téléphone', "Ça (c'est vraiment toi)", 'E'],
  ['Louise Attaque', "J't'emmène au vent", 'E'],
  ['Magic System', 'Magic in the Air', 'E'],
  ['Magic System', 'Premier gaou', 'E'],
  ['Stromae', 'Alors on danse', 'E'],
  ['Stromae', 'Papaoutai', 'E'],
  ['Kendji Girac', 'Andalouse', 'E'],
  ['Amir', "J'ai cherché", 'M'],
  ['Vegedream', 'Ramenez la coupe à la maison', 'M'],
  ['Aya Nakamura', 'Djadja', 'E'],
  ['Philippe Katerine', "Louxor j'adore", 'M'],
  ['Les Rita Mitsouko', 'Marcia Baïla', 'E'],
  ['Les Rita Mitsouko', 'Andy', 'M'],
  ['Desireless', 'Voyage voyage', 'E'],
  ['Partenaire Particulier', 'Partenaire particulier', 'E'],
  ['Plastic Bertrand', 'Ça plane pour moi', 'E'],
  ['Sheila & B. Devotion', 'Spacer', 'M'],
  ['Patrick Hernandez', 'Born to Be Alive', 'E'],
  ['Ottawan', 'D.I.S.C.O.', 'E'],
  ['Ottawan', "T'es OK", 'M'],
  ['Michel Fugain & Le Big Bazar', 'La fête', 'M'],
  ['Annie Cordy', 'La bonne du curé', 'M'],
  ['Annie Cordy', 'Tata Yoyo', 'E'],
  ['Les Forbans', 'Chante', 'M'],
  ['Johnny Hallyday', 'Allumer le feu', 'E'],
  ['France Gall', "Ella, elle l'a", 'E'],
  ['France Gall', 'Résiste', 'E'],
  ['Zouk Machine', 'Maldòn', 'E'],
  ['Khaled', "C'est la vie", 'M'],
  ['Manau', 'La tribu de Dana', 'E'],
  ['Tragédie', 'Hey Oh', 'M'],
  ['K-Maro', 'Femme Like U', 'M'],
  ['Zaz', 'Je veux', 'E'],
  ['Francky Vincent', 'Fruit de la passion', 'E'],
  ['Collectif Métissé', 'Laisse-toi aller bébé', 'M'],
  ['Zebda', 'Tomber la chemise', 'E'],
  ['Jain', 'Makeba', 'M'],
  ['Clara Luciani', 'Respire encore', 'M'],
  ['GIMS', 'Sapés comme jamais', 'E'],
  ['GIMS', 'Bella', 'E'],
  ['MIKA', 'Elle me dit', 'E'],
];

async function appel(chemin: string, jeton: string): Promise<any> {
  for (let essai = 0; ; essai += 1) {
    const r = await fetch(`https://api.music.apple.com${chemin}`, {
      headers: { Authorization: `Bearer ${jeton}` },
    });
    if (r.ok) return r.json();
    if (r.status === 404) return null;
    if (r.status === 429 && essai < 4) {
      await new Promise((res) => setTimeout(res, 1500 * (essai + 1)));
      continue;
    }
    throw new Error(`${r.status} ${r.statusText} — ${chemin}`);
  }
}

interface Piste {
  id: string;
  titre: string;
  artiste: string;
  album: string | null;
  sortie: string | null;
  isrc: string | null;
  duree: number;
  explicite: boolean;
  genres: string[];
  pochette: string | null;
  jouable: boolean;
}
function piste(t: any): Piste {
  const a = t.attributes ?? {};
  return {
    id: t.id,
    titre: a.name ?? '',
    artiste: a.artistName ?? '',
    album: a.albumName ?? null,
    sortie: a.releaseDate ?? null,
    isrc: a.isrc ?? null,
    duree: Math.round((a.durationInMillis ?? 0) / 1000),
    explicite: a.contentRating === 'explicit',
    genres: a.genreNames ?? [],
    pochette: a.artwork?.url ? a.artwork.url.replace('{w}', '600').replace('{h}', '600') : null,
    jouable: Boolean(a.playParams),
  };
}

async function pistesDe(id: string, jeton: string): Promise<{ nom: string; pistes: Piste[] }> {
  const d = await appel(`/v1/catalog/${STOREFRONT}/playlists/${id}`, jeton);
  const pl = d?.data?.[0];
  if (!pl) return { nom: '(introuvable)', pistes: [] };
  const pistes: Piste[] = (pl.relationships?.tracks?.data ?? [])
    .filter((t: any) => t.type === 'songs')
    .map(piste);
  let suite: string | undefined = pl.relationships?.tracks?.next;
  while (suite) {
    const p = await appel(suite, jeton);
    pistes.push(...(p?.data ?? []).filter((t: any) => t.type === 'songs').map(piste));
    suite = p?.next;
  }
  return { nom: pl.attributes?.name ?? '', pistes };
}

async function collecte(sortie: string, jeton: string): Promise<void> {
  const res: any = { le: new Date().toISOString(), bilans: {}, reveillon: {}, recherches: [] };
  for (const [cle, id] of Object.entries(BILANS_2026)) {
    res.bilans[cle] = { id, ...(await pistesDe(id, jeton)) };
    console.log(`bilan ${cle} : ${res.bilans[cle].nom} — ${res.bilans[cle].pistes.length} titres`);
  }
  for (const [cle, id] of Object.entries(REVEILLON)) {
    res.reveillon[cle] = { id, ...(await pistesDe(id, jeton)) };
    console.log(
      `réveillon ${cle} : ${res.reveillon[cle].nom} — ${res.reveillon[cle].pistes.length} titres`,
    );
  }
  for (const [artiste, titre, niveau] of NOUVEL_AN) {
    const d = await appel(
      `/v1/catalog/${STOREFRONT}/search?term=${encodeURIComponent(`${artiste} ${titre}`)}&types=songs&limit=8`,
      jeton,
    );
    res.recherches.push({
      artiste,
      titre,
      niveau,
      resultats: (d?.results?.songs?.data ?? []).map(piste),
    });
    await new Promise((r) => setTimeout(r, 110));
  }
  console.log(`recherches : ${res.recherches.length}`);
  writeFileSync(sortie, JSON.stringify(res));
  console.log(`écrit : ${sortie}`);
}

/** Une piste du plan : l'identifiant Apple fait foi, le reste est relu chez Apple. */
interface PistePlan {
  id: string;
  /** Niveau. */
  d: Level;
  /** Année de sortie d'origine, quand Apple date la piste de sa réédition. */
  y?: number;
  /** Autres façons de dire le titre, que la règle générale ne trouve pas. */
  a?: string[];
}
interface PlaylistPlan {
  slug: string;
  name_fr: string;
  name_en: string;
  description_fr: string;
  description_en: string;
  subtitle_fr: string;
  subtitle_en: string;
  locale_primary: string;
  theme: string | null;
  category: string;
  position_in_category: number;
  tracks: PistePlan[];
}

/** Groupes dont le nom contient « & » ou une virgule : à ne jamais découper. */
const GROUPES = [
  'Earth, Wind & Fire',
  'Kool & The Gang',
  'King Gizzard & The Lizard Wizard',
  'Sheila & B. Devotion',
  'Michel Fugain & Le Big Bazar',
  'Macklemore & Ryan Lewis',
  'Bill Medley & Jennifer Warnes',
  'Otis Redding & Carla Thomas',
  'Bigflo & Oli',
  'Bello&Dallas',
];
const unique = (l: string[]): string[] => [...new Set(l.map((x) => x.trim()).filter(Boolean))];

/** Le titre tel qu'on le dit : sans « (feat. …) », « [Radio Edit] », « - Single Version ». */
function aliasTitre(titre: string): string[] {
  const nu = titre
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(/\s+-\s+.*$/, '')
    .trim();
  return unique([titre, titre.toLowerCase(), nu, nu.toLowerCase()]);
}
/** L'artiste, puis chacun des artistes crédités : en trouver un suffit. */
function aliasArtiste(artiste: string): string[] {
  let reste = artiste;
  const proteges: string[] = [];
  for (const g of GROUPES) {
    if (reste.includes(g)) {
      proteges.push(g);
      reste = reste.replace(g, '');
    }
  }
  const morceaux = reste.split(/\s*(?:,|&)\s*/).filter((m) => m.trim().length > 1);
  const tous = [...proteges, ...morceaux];
  return unique([artiste, artiste.toLowerCase(), ...(tous.length > 1 ? tous : [])]);
}

async function ecrire(vraiment: boolean, jeton: string): Promise<void> {
  const plan = JSON.parse(readFileSync(PLAN, 'utf8')) as { playlists: PlaylistPlan[] };
  const prisma = new PrismaClient();
  try {
    // 1 — chaque identifiant est relu dans la boutique française, par lots :
    // titre, artiste, pochette et année viennent d'Apple, pas du plan.
    const ids = [...new Set(plan.playlists.flatMap((p) => p.tracks.map((t) => t.id)))];
    const fiches = new Map<string, Piste>();
    for (let i = 0; i < ids.length; i += 100) {
      const d = await appel(
        `/v1/catalog/${STOREFRONT}/songs?ids=${ids.slice(i, i + 100).join(',')}`,
        jeton,
      );
      for (const s of d?.data ?? []) fiches.set(s.id, piste(s));
    }
    const jouables = [...fiches.values()].filter((f) => f.jouable).length;
    console.log(`identifiants Apple : ${ids.length} — jouables dans la boutique FR : ${jouables}`);

    for (const def of plan.playlists) {
      const vus = new Set<string>();
      const pistes: Array<{ plan: PistePlan; fiche: Piste }> = [];
      const ecartes: string[] = [];
      for (const t of def.tracks) {
        const fiche = fiches.get(t.id);
        if (!fiche || !fiche.jouable) ecartes.push(`${t.id} (absent de la boutique)`);
        else if (vus.has(t.id)) ecartes.push(`${t.id} (en double)`);
        else {
          vus.add(t.id);
          pistes.push({ plan: t, fiche });
        }
      }
      const parNiveau: Record<string, number> = { EASY: 0, MEDIUM: 0, EXPERT: 0 };
      for (const t of pistes) parNiveau[t.plan.d] = (parNiveau[t.plan.d] ?? 0) + 1;
      console.log(
        `\n=== ${def.name_fr} [${def.slug}] — ${pistes.length} titres ` +
          `(facile ${parNiveau.EASY}, moyen ${parNiveau.MEDIUM}, difficile ${parNiveau.EXPERT})`,
      );
      if (ecartes.length) console.log(`   écartés : ${ecartes.join(', ')}`);
      const lignes = pistes.map(({ plan: t, fiche }, i) => ({
        position: i + 1,
        title: fiche.titre,
        artist: fiche.artiste,
        year: t.y ?? (fiche.sortie ? Number.parseInt(fiche.sortie.slice(0, 4), 10) : null),
        difficulty: t.d,
        apple_music_id: fiche.id,
        cover_url: fiche.pochette,
        title_aliases: unique([...aliasTitre(fiche.titre), ...(t.a ?? [])]),
        artist_aliases: aliasArtiste(fiche.artiste),
      }));
      if (process.argv.includes('--detail')) {
        for (const l of lignes) {
          console.log(
            `   ${String(l.position).padStart(3)} ${l.difficulty.slice(0, 2)} ${l.year} | ${l.artist} — ${l.title}` +
              ` | ${fiches.get(l.apple_music_id)?.album ?? ''} | ${l.title_aliases.slice(2).join(' / ')}` +
              ` | ${l.artist_aliases.slice(2).join(' / ')}`,
          );
        }
      }
      if (!vraiment) continue;

      const meta = {
        name_fr: def.name_fr,
        name_en: def.name_en,
        description_fr: def.description_fr,
        description_en: def.description_en,
        subtitle_fr: def.subtitle_fr,
        subtitle_en: def.subtitle_en,
        locale_primary: def.locale_primary,
        theme: def.theme,
        difficulty: 'MEDIUM' as Level,
        visibility: 'public' as const,
        category: def.category,
        position_in_category: def.position_in_category,
        forced_source: 'apple_music',
        updated_at: new Date(),
      };
      const existante = await prisma.officialPlaylist.findFirst({ where: { slug: def.slug } });
      const pl = existante
        ? await prisma.officialPlaylist.update({ where: { id: existante.id }, data: meta })
        : await prisma.officialPlaylist.create({ data: { slug: def.slug, ...meta } });
      await prisma.$transaction([
        prisma.officialPlaylistTrack.deleteMany({ where: { playlist_id: pl.id } }),
        prisma.officialPlaylistTrack.createMany({
          data: lignes.map((l) => ({
            ...l,
            playlist_id: pl.id,
            aliases_source: 'manuel-claude',
            is_playable: true,
            playability_checked_at: new Date(),
          })),
        }),
        prisma.officialPlaylist.update({
          where: { id: pl.id },
          data: { track_count: lignes.length },
        }),
      ]);
      console.log(`   → écrite`);
    }
    if (!vraiment) console.log('\nRien n’a été écrit. Relancer avec --ecrire.');
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  if (!isAppleMusicConfigured()) {
    console.error('Identifiants Apple absents (APPLE_TEAM_ID / KEY_ID / PRIVATE_KEY).');
    process.exit(1);
  }
  const { token: jeton } = getAppleDeveloperToken();
  const args = process.argv.slice(2);
  const sortie = args.find((a) => a.startsWith('--collecte='))?.slice('--collecte='.length);
  if (sortie) await collecte(sortie, jeton);
  else await ecrire(args.includes('--ecrire'), jeton);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
