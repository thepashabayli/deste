// Ready-made games. "ok" is the index of the right answer and is never sent to a player before they answer.
const v = (slug, title, ...q) => ({ slug, title, kind: 'vote', questions: q.map(t => ({ t })) });
const z = (slug, title, ...q) => ({ slug, title, kind: 'quiz', questions: q.map(([t, a, ok]) => ({ t, a, ok })) });
export const GAMES = [
  v('v-likely', 'Bizdən kim...', 'Kim görüşə bir saat gecikər?', 'Kim təsadüfən məşhur olar?', 'Kim öz ad gününü unudar?'),
  v('v-trip', 'Səfər mükafatları', 'Kim lazım olandan üç dəfə çox əşya götürər?', 'Xəritəni kimə etibar etmək olmaz?', 'Yolda musiqini kim seçməlidir?'),
  v('v-chat', 'Söhbətin günahkarları', 'Kim səkkiz dəqiqəlik səsli mesaj göndərər?', 'Kim üç gündən sonra cavab yazar?', 'Kim oxuyub cavab verməz?'),
  v('v-kitchen', 'Mətbəx fəlakəti', 'Kim suyu da yandırar?', 'Kimin yeməyinə pul verərdin?', 'Kim yalnız dadına baxmağa gələr?'),
  z('q-baku', 'Bakını tanıyırsan?', ['Bakı metrosu neçənci ildə açılıb?', ['1957', '1967', '1977'], 1], ['Heydər Əliyev Mərkəzinin memarı kimdir?', ['Zaha Hadid', 'Norman Foster', 'Frank Gehry'], 0], ['Alov Qüllələri neçə binadan ibarətdir?', ['İki', 'Üç', 'Dörd'], 1]),
  z('q-year', 'Hansı il idi?', ['Bakı Avroviziyaya ev sahibliyi edib', ['2010', '2012', '2014'], 1], ['Bakıda ilk Formula 1 yarışı keçirilib', ['2016', '2018', '2014'], 0], ['"Leyli və Məcnun" operasının premyerası olub', ['1908', '1918', '1928'], 0]),
  z('q-mix', 'Cümə viktorinası', ['Nərd taxtasında neçə xana (üçbucaq) var?', ['20', '24', '28'], 1], ['Azərbaycanın ən hündür zirvəsi hansıdır?', ['Bazardüzü', 'Şahdağ', 'Tufandağ'], 0], ['Sahəsinə görə dünyanın ən böyük gölü hansıdır?', ['Yuxarı göl', 'Viktoriya', 'Xəzər'], 2])
];
