import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogGuess, episodeCode, episodeNumbers, parseTitle, toYear } from '../src/core/title.ts';

const title = (raw: string) => parseTitle(raw)?.title;

test('site prefix and suffix, in English and Dutch', () => {
  assert.equal(title('Prime Video: Fall'), 'Fall');
  assert.equal(title('Amazon.com: Fall'), 'Fall');
  assert.equal(title('Amazon.nl: Fall'), 'Fall');
  assert.equal(title('Watch Fall | Prime Video'), 'Fall');
  assert.equal(title('Fall bekijken | Prime Video'), 'Fall');
  assert.equal(title('Fall kijken | Prime Video'), 'Fall');
  assert.equal(title('Fall - Prime Video'), 'Fall');
  assert.equal(title('  Fall   '), 'Fall');
});

test('other sites in the tab title', () => {
  assert.equal(title('Fall | Netflix'), 'Fall');
  assert.equal(title('Watch Fall | Disney+'), 'Fall');
  assert.equal(title('Fall (2022) - YouTube'), 'Fall');
  assert.equal(parseTitle('Netflix'), undefined);
});

test('watch verbs in other languages', () => {
  assert.equal(title('Fall ansehen | Prime Video'), 'Fall');
  assert.equal(title('Amazon.de: Fall online ansehen | Prime Video'), 'Fall');
  assert.equal(title('Regarder Fall | Prime Video'), 'Fall');
  assert.equal(title('Ver Fall | Prime Video'), 'Fall');
  assert.equal(title('Guarda Fall | Prime Video'), 'Fall');
});

test('watch verbs are kept without the "| Prime Video" marker', () => {
  assert.equal(title('Prime Video: Watch Dogs'), 'Watch Dogs');
  assert.equal(title('Watch Dogs'), 'Watch Dogs');
  assert.equal(title('Watch Watch Dogs | Prime Video'), 'Watch Dogs');
  assert.equal(title('Ver'), 'Ver');
});

test('format and language tags', () => {
  assert.equal(title('Fall (4K UHD)'), 'Fall');
  assert.equal(title('Fall [dt./OV]'), 'Fall');
  assert.equal(title('Fall [OV/OmU] (HD)'), 'Fall');
  assert.equal(title('Prime Video: Fall (Dutch Subtitled)'), 'Fall');
  assert.equal(title('Prime Video: The Batman (4K UHD) [dt./OV]'), 'The Batman');
});

test('year in brackets after the title', () => {
  assert.deepEqual(parseTitle('Fall (2022)'), { title: 'Fall', year: 2022 });
  assert.deepEqual(parseTitle('Fall [2022]'), { title: 'Fall', year: 2022 });
  assert.deepEqual(parseTitle('Fall (2022) (4K UHD)'), { title: 'Fall', year: 2022 });
  assert.deepEqual(parseTitle('Watch Fall (2022) | Prime Video'), { title: 'Fall', year: 2022 });
  assert.deepEqual(parseTitle('Prime Video: 1917 (2019)'), { title: '1917', year: 2019 });
  assert.deepEqual(parseTitle('Fall'), { title: 'Fall' });
});

test('years that belong to the title or are out of range', () => {
  assert.deepEqual(parseTitle('2012'), { title: '2012' });
  assert.deepEqual(parseTitle('Blade Runner 2049'), { title: 'Blade Runner 2049' });
  assert.deepEqual(parseTitle('Fall (1899)'), { title: 'Fall (1899)' });
  assert.deepEqual(parseTitle('Fall (2100)'), { title: 'Fall (2100)' });
});

test('real titles with punctuation and brackets stay intact', () => {
  assert.equal(title('Mission: Impossible - Dead Reckoning Part One'), 'Mission: Impossible - Dead Reckoning Part One');
  assert.equal(title('Prime Video: Spider-Man: Into the Spider-Verse'), 'Spider-Man: Into the Spider-Verse');
  assert.equal(title('Sicario (Ultra Cut)'), 'Sicario (Ultra Cut)');
  assert.equal(title('[REC]'), '[REC]');
  assert.equal(title('[REC] 2'), '[REC] 2');
});

test('nothing but site text is no title', () => {
  assert.equal(parseTitle(''), undefined);
  assert.equal(parseTitle('   '), undefined);
  assert.equal(parseTitle('Prime Video'), undefined);
  assert.equal(parseTitle('Amazon.nl'), undefined);
  assert.equal(parseTitle('Prime Video:'), undefined);
});

test('toYear reads years, dates and epochs', () => {
  assert.equal(toYear(2022), 2022);
  assert.equal(toYear('2022'), 2022);
  assert.equal(toYear('2022-09-02'), 2022);
  assert.equal(toYear('September 2, 2022'), 2022);
  assert.equal(toYear(1662076800000), 2022);
  assert.equal(toYear('1662076800000'), 2022);
  assert.equal(toYear(1662076800), 2022);
  assert.equal(toYear(1850), undefined);
  assert.equal(toYear(12345), undefined);
  assert.equal(toYear('Fall'), undefined);
  assert.equal(toYear(null), undefined);
  assert.equal(toYear(true), undefined);
});

test('catalog: movie with a release date', () => {
  const entries = [{ id: 'amzn1.dv.gti.1', title: 'Fall', type: 'MOVIE', entityType: 'Movie', releaseDate: 1662076800000, runtimeSeconds: 6420 }];
  assert.deepEqual(catalogGuess(entries), { title: 'Fall', year: 2022 });
});

test('catalog: year from a year field, a tag in the title, or missing', () => {
  assert.deepEqual(catalogGuess([{ title: 'Fall', type: 'MOVIE', releaseYear: 2022 }]), { title: 'Fall', year: 2022 });
  assert.deepEqual(catalogGuess([{ title: 'Fall (2022) (4K UHD)', type: 'MOVIE', releaseYear: 2021 }]), { title: 'Fall', year: 2022 });
  assert.deepEqual(catalogGuess([{ title: 'Fall', type: 'MOVIE', runtimeSeconds: 6420, episodeNumber: 0 }]), { title: 'Fall' });
});

test('catalog: episode gives the series title without a year, flagged', () => {
  const entries = [
    { title: 'Pilot', type: 'EPISODE', entityType: 'TV Show', episodeNumber: 1, seasonNumber: 1, releaseDate: 1556668800000 },
    { title: 'Season 1', type: 'SEASON', entityType: 'TV Season' },
    { title: 'The Boys', type: 'SHOW', entityType: 'TV Show' },
  ];
  assert.deepEqual(catalogGuess(entries), { title: 'The Boys', episode: true, season: 1, number: 1 });
});

test('catalog: the season number may sit on the season entry', () => {
  const entries = [{ title: 'Pilot', type: 'EPISODE', episodeNumber: 4 }, { title: 'Season 2', type: 'SEASON', seasonNumber: 2 }, { title: 'The Boys', type: 'SHOW' }];
  assert.deepEqual(catalogGuess(entries), { title: 'The Boys', episode: true, season: 2, number: 4 });
});

test('catalog: episode without a series entry, no title, or nothing', () => {
  assert.deepEqual(catalogGuess([{ title: 'Pilot', type: 'EPISODE' }, { title: 'Season 1', type: 'SEASON' }]), { title: 'Pilot', episode: true });
  assert.equal(catalogGuess([{ title: 'Prime Video', type: 'MOVIE' }]), undefined);
  assert.equal(catalogGuess([]), undefined);
});

test('episode labels: S01E02, S1:E3, T1:E3, 1x02, Season 1 Episode 2', () => {
  assert.deepEqual(episodeNumbers('S01E02'), { season: 1, number: 2 });
  assert.deepEqual(episodeNumbers('s1 e3'), { season: 1, number: 3 });
  assert.deepEqual(episodeNumbers('S1:E3 Reckoning'), { season: 1, number: 3 });
  assert.deepEqual(episodeNumbers('T2:E1 Ouroboros'), { season: 2, number: 1 });
  assert.deepEqual(episodeNumbers('Show 3x07 Name'), { season: 3, number: 7 });
  assert.deepEqual(episodeNumbers('Season 1, Episode 12'), { season: 1, number: 12 });
  assert.deepEqual(episodeNumbers('Breaking.Bad.S05E14.720p'), { season: 5, number: 14 });
  for (const film of ['Fall', 'Blade Runner 2049', 'Se7en', 'X2: X-Men United', 'E1', 'Mission: Impossible', 'A 4x4 adventure']) {
    assert.equal(episodeNumbers(film), undefined, film);
  }
  assert.equal(episodeCode(1, 3), 'S01E03');
  assert.equal(episodeCode(12, 104), 'S12E104');
});

test('titles with an episode label give the series, season and episode, no year or episode name', () => {
  assert.deepEqual(parseTitle('Breaking Bad S01E02 Cat’s in the Bag'), { title: 'Breaking Bad', episode: true, season: 1, number: 2 });
  assert.deepEqual(parseTitle('The Office - 2x05 - Halloween | Netflix'), { title: 'The Office', episode: true, season: 2, number: 5 });
  assert.deepEqual(parseTitle('Dark (2017) Season 1 Episode 3'), { title: 'Dark', episode: true, season: 1, number: 3 });
  assert.deepEqual(parseTitle('Andor: S1:E3'), { title: 'Andor', episode: true, season: 1, number: 3 });
  // Nothing before the label: not a title.
  assert.equal(parseTitle('S01E02'), undefined);
  // Films stay films.
  assert.deepEqual(parseTitle('Fall (2022)'), { title: 'Fall', year: 2022 });
  assert.deepEqual(parseTitle('Star Wars: Episode IV - A New Hope'), { title: 'Star Wars: Episode IV - A New Hope' });
});

test('standalone episode labels (anime / single-season) default to season 1', () => {
  assert.deepEqual(parseTitle('Naruto Episode 1'), { title: 'Naruto', episode: true, season: 1, number: 1 });
  assert.deepEqual(parseTitle('One Piece Episode 1050 (English Dubbed)'), { title: 'One Piece', episode: true, season: 1, number: 1050 });
  assert.deepEqual(parseTitle('Attack on Titan Ep. 5'), { title: 'Attack on Titan', episode: true, season: 1, number: 5 });
  assert.deepEqual(parseTitle('Naruto Shippuden Ep 12 - Filler'), { title: 'Naruto Shippuden', episode: true, season: 1, number: 12 });
  assert.equal(parseTitle('Episode 1'), undefined);
});
