/* Hexagraphe — logique du jeu.
 *
 * Lit les fichiers produits par pipeline/build.py (dossier data/),
 * dessine les cartes avec D3 et garde la partie dans le navigateur
 * (localStorage). Aucun serveur nécessaire.
 *
 * Les cartes passées se jouent depuis le bouton Archives (adresse ?jour=N).
 * Elles ne comptent pas dans les statistiques ; les jours futurs sont refusés.
 */
"use strict";

// Numéro de version (?v=… dans index.html, changé à chaque publication par publier.ps1).
// Il est ajouté aux fichiers de données : après une mise à jour, les navigateurs
// les rechargent au lieu de réutiliser leur ancienne copie.
const VERSION = new URL(document.currentScript.src).searchParams.get("v") || "";

const ESSAIS_MAX = 6;
const CLE_PLANNING = "carte-mystere";          // identique à pipeline/build.py
// Indices : chacun se débloque après N mauvaises réponses, puis s'ouvre d'un clic.
const INDICES = [
  { apres: 2, titre: "Thème" },
  { apres: 4, titre: "Carte proche" },
];
// Rampe chaude jaune → orange → rose → violet. La clarté baisse régulièrement
// d'un bout à l'autre : l'ordre reste lisible pour les daltoniens.
const RAMPE = ["#fff3b0", "#ffd36e", "#ffa94d", "#ff7b54", "#f2547d", "#c4459b", "#8a3fa8", "#4f2a8c"];
const couleur = d3.interpolateRgbBasis(RAMPE);

// ---------------------------------------------------------------------------
// Petits utilitaires
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const sansAccents = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function decoder(texte, n) {
  // Inverse de encoder() dans build.py : base64 puis XOR avec une clé du jour.
  const cle = new TextEncoder().encode(`${CLE_PLANNING}-${n}`);
  const octets = Uint8Array.from(atob(texte), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(octets.map((b, i) => b ^ cle[i % cle.length]));
}

function formater(valeur, v) {
  return valeur.toLocaleString("fr-FR", { maximumFractionDigits: v.decimales, minimumFractionDigits: 0 });
}

/** Rang moyen (0 = plus petit) → position entre 0 et 1, gestion des ex-aequo. */
function positions(valeurs) {
  const ordre = valeurs.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const rangs = new Array(valeurs.length);
  for (let i = 0; i < ordre.length;) {
    let j = i;
    while (j + 1 < ordre.length && ordre[j + 1][0] === ordre[i][0]) j++;
    for (let k = i; k <= j; k++) rangs[ordre[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return rangs.map((r) => r / (valeurs.length - 1));
}

function toast(message) {
  const t = $("toast");
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toast.minuteur);
  toast.minuteur = setTimeout(() => (t.hidden = true), 2500);
}

// ---------------------------------------------------------------------------
// Chargement
// ---------------------------------------------------------------------------
const D = {};   // toutes les données

async function charger() {
  const lire = (f) => fetch(`data/${f}?v=${VERSION}`).then((r) => {
    if (!r.ok) throw new Error(`${f} : ${r.status}`);
    return r.json();
  });
  const [geo, catalogue, valeurs, correlations, planning] = await Promise.all([
    lire("departements.geojson"), lire("catalogue.json"), lire("valeurs.json"),
    lire("correlations.json"), lire("planning.json"),
  ]);
  D.themes = catalogue.themes;                         // [{id, nom}]
  D.theme = Object.fromEntries(D.themes.map((t) => [t.id, t]));
  D.liste = catalogue.variables;
  D.catalogue = Object.fromEntries(D.liste.map((v) => [v.id, v]));
  D.deps = valeurs.departements;                       // [{code, nom}] dans l'ordre des valeurs
  D.valeurs = valeurs.valeurs;                         // id -> [valeur par département]
  D.indexCorr = Object.fromEntries(correlations.ids.map((id, i) => [id, i]));
  D.rho = correlations.rho;
  D.planning = planning;

  // Les contours sont projetés une seule fois, puis réutilisés par toutes les cartes.
  const L = 600, H = 600;
  const projection = d3.geoConicConformal().parallels([44, 49]).rotate([-3, 0])
    .fitExtent([[4, 4], [L - 4, H - 4]], geo);
  const chemin = d3.geoPath(projection);
  const indexDep = Object.fromEntries(D.deps.map((d, i) => [d.code, i]));
  D.formes = geo.features.map((f) => ({ i: indexDep[f.properties.code], d: chemin(f) }));
  D.taille = [L, H];
}

function correlation(a, b) {
  return D.rho[D.indexCorr[a]][D.indexCorr[b]];
}

// ---------------------------------------------------------------------------
// Dessin d'une carte
// ---------------------------------------------------------------------------
function dessinerCarte(svg, idVariable, { montrerValeurs }) {
  const v = D.catalogue[idVariable];
  const vals = D.valeurs[idVariable];
  const pos = positions(vals);   // on colore selon le rang : cohérent avec Spearman
  const s = d3.select(svg)
    .attr("viewBox", `0 0 ${D.taille[0]} ${D.taille[1]}`);
  s.selectAll("path.dep")
    .data(D.formes)
    .join("path")
    .attr("class", "dep")
    .attr("d", (f) => f.d)
    .attr("fill", (f) => couleur(pos[f.i]))
    .on("mousemove", (ev, f) => {
      const dep = D.deps[f.i];
      const visible = typeof montrerValeurs === "function" ? montrerValeurs() : montrerValeurs;
      const texte = visible
        ? `<b>${dep.nom}</b><br>${formater(vals[f.i], v)} ${v.unite}`
        : `<b>${dep.nom}</b>`;
      const bulle = $("infobulle");
      bulle.innerHTML = texte;
      bulle.hidden = false;
      bulle.style.left = `${Math.min(ev.clientX + 12, window.innerWidth - 250)}px`;
      bulle.style.top = `${ev.clientY + 12}px`;
    })
    .on("mouseleave", () => ($("infobulle").hidden = true));
}

// ---------------------------------------------------------------------------
// État de la partie (localStorage)
// ---------------------------------------------------------------------------
let jour, mystere, archive, partie, nAujourdhui;

function dateDuJour(n) {
  const [a, m, j] = D.planning.debut.split("-").map(Number);
  return new Date(a, m - 1, j + n - 1);
}

function numeroDuJour() {
  const auj = new Date();
  const aujMinuit = new Date(auj.getFullYear(), auj.getMonth(), auj.getDate());
  nAujourdhui = Math.round((aujMinuit - dateDuJour(1)) / 864e5) + 1;
  // ?jour=N ouvre une archive. Les jours futurs sont refusés (pas de spoiler).
  const p = parseInt(new URLSearchParams(location.search).get("jour"), 10);
  if (p >= 1 && p < nAujourdhui) return { n: p, archive: true };
  return { n: nAujourdhui, archive: false };
}

const clePartie = (n = jour) => `lcm-partie-${n}`;
function sauver() { localStorage.setItem(clePartie(), JSON.stringify(partie)); }
function chargerPartie(n = jour) {
  try { return JSON.parse(localStorage.getItem(clePartie(n))) || null; } catch { return null; }
}

// ---------------------------------------------------------------------------
// Archives : toutes les cartes passées, jouables à tout moment
// ---------------------------------------------------------------------------
function afficherArchives() {
  const liste = $("liste-archives");
  liste.innerHTML = "";
  const fmt = { weekday: "short", day: "numeric", month: "short" };
  for (let n = Math.min(nAujourdhui, D.planning.jours.length); n >= 1; n--) {
    const p = chargerPartie(n);
    let etat = "À jouer", classe = "a-jouer", reponse = "";
    if (p && p.fini) {
      const v = D.catalogue[decoder(D.planning.jours[n - 1], n)];
      reponse = v ? v.court : "";
      etat = p.gagne ? `Trouvé en ${p.essais.length}` : "Raté";
      classe = p.gagne ? "gagne" : "perdu";
    } else if (p && p.essais.length) {
      etat = "En cours"; classe = "en-cours";
    }
    const li = document.createElement("li");
    li.innerHTML = `
      <a href="${n === nAujourdhui ? "./" : `?jour=${n}`}" class="${n === jour ? "actuel" : ""}">
        <span class="num">n°${n}</span>
        <span class="quand">${n === nAujourdhui ? "Aujourd'hui" : dateDuJour(n).toLocaleDateString("fr-FR", fmt)}
          ${reponse ? `<small>${reponse}</small>` : ""}</span>
        <span class="etat ${classe}">${etat}</span>
      </a>`;
    liste.appendChild(li);
  }
  $("archives").showModal();
  liste.querySelector(".actuel")?.scrollIntoView({ block: "center" });
}

function lireStats() {
  const vide = { jouees: 0, gagnees: 0, serie: 0, serieMax: 0, dernierJour: null, repartition: {} };
  try { return { ...vide, ...JSON.parse(localStorage.getItem("lcm-stats")) }; } catch { return vide; }
}

function enregistrerStats(gagne, nbEssais) {
  if (archive) return;
  const s = lireStats();
  if (s.dernierJour === jour) return;          // déjà comptée
  s.jouees++;
  if (gagne) {
    s.gagnees++;
    s.serie = s.dernierJourGagne === jour - 1 ? s.serie + 1 : 1;
    s.serieMax = Math.max(s.serieMax, s.serie);
    s.dernierJourGagne = jour;
    s.repartition[nbEssais] = (s.repartition[nbEssais] || 0) + 1;
  } else {
    s.serie = 0;
  }
  s.dernierJour = jour;
  localStorage.setItem("lcm-stats", JSON.stringify(s));
}

// ---------------------------------------------------------------------------
// Saisie semi-automatique
// ---------------------------------------------------------------------------
let suggestionsCourantes = [];
let selection = -1;

function chercher(texte) {
  const mots = sansAccents(texte).split(/\s+/).filter(Boolean);
  if (!mots.length) return [];
  return D.liste
    .filter((v) => !partie.essais.includes(v.id))
    .map((v) => {
      // On cherche dans le nom court, le nom complet, les mots-clés et le thème.
      // Chaque mot tapé doit être le début d'un mot (« ag » → agriculture), ou,
      // s'il fait 4 lettres ou plus, apparaître n'importe où (« soleil » → ensoleillement).
      const noms = sansAccents(`${v.court} ${v.nom}`);
      const motsCible = sansAccents(`${noms} ${v.mots} ${D.theme[v.theme].nom}`).split(/[\s'’()\-+/]+/);
      const debut = (m) => motsCible.some((c) => c.startsWith(m));
      // Le milieu de mot ne s'applique qu'aux noms (pas aux mots-clés : « pluvieux » ≠ « vieux »).
      if (!mots.every((m) => debut(m) || (m.length >= 4 && noms.includes(m)))) return null;
      // Classement : début du nom court, puis début d'un mot, puis milieu de mot.
      const score = sansAccents(v.court).startsWith(mots[0]) ? 0 : mots.every(debut) ? 1 : 2;
      return { v, score };
    })
    .filter(Boolean)
    .sort((a, b) => a.score - b.score || a.v.court.localeCompare(b.v.court, "fr"))
    .slice(0, 8)
    .map((x) => x.v);
}

function afficherSuggestions() {
  const ul = $("suggestions");
  const texte = $("saisie").value.trim();
  suggestionsCourantes = chercher(texte);
  selection = suggestionsCourantes.length ? 0 : -1;
  ul.innerHTML = "";
  if (!texte) { ul.hidden = true; $("saisie").setAttribute("aria-expanded", "false"); return; }
  if (!suggestionsCourantes.length) {
    ul.innerHTML = `<li class="vide">Aucune statistique ne correspond</li>`;
  }
  suggestionsCourantes.forEach((v, i) => {
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    const t = D.theme[v.theme];
    li.innerHTML = `<span>${v.court}</span><span class="cat">${t.nom}</span>`;
    li.addEventListener("mousedown", (e) => { e.preventDefault(); proposer(v.id); });
    ul.appendChild(li);
  });
  marquerSelection();
  ul.hidden = false;
  $("saisie").setAttribute("aria-expanded", "true");
}

function marquerSelection() {
  [...$("suggestions").children].forEach((li, i) =>
    li.setAttribute("aria-selected", i === selection ? "true" : "false"));
}

function clavier(e) {
  const n = suggestionsCourantes.length;
  if (e.key === "ArrowDown" && n) { selection = (selection + 1) % n; marquerSelection(); e.preventDefault(); }
  else if (e.key === "ArrowUp" && n) { selection = (selection - 1 + n) % n; marquerSelection(); e.preventDefault(); }
  else if (e.key === "Enter" && selection >= 0) { proposer(suggestionsCourantes[selection].id); e.preventDefault(); }
  else if (e.key === "Escape") { $("suggestions").hidden = true; }
}

// ---------------------------------------------------------------------------
// Déroulement de la partie
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Mesure d'audience (GoatCounter) : anonyme, sans cookie.
// Si le script est bloqué (bloqueur de pub…), rien n'est envoyé et le jeu
// fonctionne normalement.
// ---------------------------------------------------------------------------
function suivre(evenement) {
  try {
    if (window.goatcounter && typeof window.goatcounter.count === "function") {
      window.goatcounter.count({ path: evenement, title: evenement, event: true });
    }
  } catch { /* la mesure ne doit jamais gêner le jeu */ }
}

function aujourdhuiISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Premier essai d'une partie : partie du jour (nouveau / revenu) ou archive. */
function signalerDebutPartie() {
  if (archive) { suivre("archive-jouee"); return; }
  suivre("partie-commencee");
  try {
    const derniere = localStorage.getItem("lcm-derniere-partie");
    // Les joueurs d'avant la mise en place de la mesure ont déjà des statistiques.
    const dejaJoue = derniere || lireStats().jouees > 0;
    if (!dejaJoue) suivre("joueur-nouveau");
    else if (derniere !== aujourdhuiISO()) suivre("joueur-revenu");
    localStorage.setItem("lcm-derniere-partie", aujourdhuiISO());
  } catch { /* localStorage indisponible (navigation privée stricte…) */ }
}

function proposer(id) {
  if (partie.fini || partie.essais.includes(id)) return;
  const premierEssai = partie.essais.length === 0;
  partie.essais.push(id);
  if (id === mystere) { partie.fini = true; partie.gagne = true; }
  else if (partie.essais.length >= ESSAIS_MAX) { partie.fini = true; partie.gagne = false; }
  if (premierEssai) signalerDebutPartie();
  if (partie.fini) {
    enregistrerStats(partie.gagne, partie.essais.length);
    if (!archive) suivre(partie.gagne ? "partie-gagnee" : "partie-perdue");
  }
  sauver();
  themeOuvert = null;   // referme la liste : le nouvel essai apparaît juste en dessous
  $("saisie").value = "";
  $("suggestions").hidden = true;
  afficherTout();
  if (!partie.fini) $("saisie").focus();
}

function scoreDe(id) {
  const r = id === mystere ? 1 : correlation(id, mystere);
  const pct = Math.round(Math.abs(r) * 100);
  // « Inversée » n'a de sens que si la ressemblance est réelle.
  return { pct, inverse: r < 0 && pct >= 25 && id !== mystere };
}

function carre(id) {
  if (id === mystere) return "🟩";
  const { pct } = scoreDe(id);
  return pct >= 60 ? "🟨" : pct >= 30 ? "🟧" : "🟥";
}

function classeScore(id) {
  if (id === mystere) return "gagne";
  const { pct } = scoreDe(id);
  return pct >= 60 ? "chaud" : pct >= 30 ? "tiede" : "froid";
}

function afficherEssais() {
  const ol = $("essais");
  ol.innerHTML = "";
  // Du plus récent au plus ancien.
  [...partie.essais].reverse().forEach((id) => {
    const v = D.catalogue[id];
    const { pct, inverse } = scoreDe(id);
    const li = document.createElement("li");
    li.className = "essai" + (id === mystere ? " trouve" : "");
    li.title = v.nom;   // le nom précis reste accessible au survol
    li.innerHTML = `
      <div class="haut">
        <span class="nom">${v.court}</span>
        <span class="score ${classeScore(id)}">${id === mystere ? "Trouvé" : `${pct}%`}</span>
      </div>
      ${inverse ? '<span class="tag">inversée</span>' : ""}
      <svg role="img" aria-label="Carte : ${v.court}"></svg>`;
    ol.appendChild(li);
    dessinerCarte(li.querySelector("svg"), id, { montrerValeurs: true });
  });
}

/** Réponse non encore essayée qui ressemble le plus à la carte mystère. */
function carteProche() {
  return D.liste
    .filter((v) => v.id !== mystere && !partie.essais.includes(v.id))
    .map((v) => ({ v, r: correlation(v.id, mystere) }))
    .sort((a, b) => Math.abs(b.r) - Math.abs(a.r))[0];
}

function texteIndice(k) {
  const v = D.catalogue[mystere];
  if (k === 0) return D.theme[v.theme].nom;
  // Carte proche : choisie au moment du clic puis mémorisée, elle ne change plus ensuite.
  const p = D.catalogue[partie.proche];
  const pct = Math.round(Math.abs(correlation(p.id, mystere)) * 100);
  return `${p.court} · ${pct} %${correlation(p.id, mystere) < 0 ? " (inversée)" : ""}`;
}

function ouvrirIndice(k) {
  if (k === 1) partie.proche = carteProche().v.id;
  partie.indices.push(k);
  sauver();
  afficherIndices();
}

function afficherIndices() {
  const zone = $("indices");
  zone.innerHTML = "";
  if (partie.fini) return;
  const erreurs = partie.essais.length;
  // Deux cases toujours visibles : en pointillés (verrouillée), pleine (à ouvrir), ou ouverte.
  INDICES.forEach((ind, k) => {
    const el = document.createElement(partie.indices.includes(k) ? "div" : "button");
    if (partie.indices.includes(k)) {
      el.className = "indice revele";
      el.innerHTML = `<span class="t">${ind.titre}</span><span class="v">${texteIndice(k)}</span>`;
    } else if (erreurs >= ind.apres) {
      el.type = "button";
      el.className = "indice dispo";
      el.innerHTML = `<span class="t">Indice ${k + 1}</span><span class="v">${ind.titre}</span>`;
      el.addEventListener("click", () => ouvrirIndice(k));
    } else {
      const n = ind.apres - erreurs;
      el.type = "button";
      el.disabled = true;
      el.className = "indice verrou";
      el.innerHTML = `<span class="t">${ind.titre}</span><span class="v">dans ${n} essai${n > 1 ? "s" : ""}</span>`;
    }
    zone.appendChild(el);
  });
}

function texteDePartage() {
  const carres = partie.essais.map((id) =>
    id === mystere ? "🟩" : `${carre(id)} ${scoreDe(id).pct}%`).join(" ");
  const bilan = partie.gagne
    ? `trouvée en ${partie.essais.length} essai${partie.essais.length > 1 ? "s" : ""}`
    : "pas trouvée";
  const nb = partie.indices.length;
  const indices = nb ? ` (${nb} indice${nb > 1 ? "s" : ""})` : "";
  return `Hexagraphe n°${jour}\n${carres}\n${bilan}${indices}\n${location.origin}${location.pathname}`;
}

async function partager() {
  suivre("partage");
  const texte = texteDePartage();
  try {
    await navigator.clipboard.writeText(texte);
    toast("Résultat copié ! Collez-le où vous voulez.");
  } catch {
    // Repli pour les navigateurs qui refusent l'accès au presse-papiers.
    window.prompt("Copiez votre résultat :", texte);
  }
}

function afficherFin() {
  const zone = $("fin");
  if (!partie.fini) { zone.hidden = true; return; }
  const v = D.catalogue[mystere];
  const s = lireStats();
  const n = partie.essais.length;
  zone.innerHTML = `

    <h2>${partie.gagne ? `Trouvé en ${n} essai${n > 1 ? "s" : ""} !` : "Raté ! C'était…"}</h2>
    <p class="reponse">${v.court}</p>
    <p class="explication">${v.explication}</p>
    <p class="source">${v.nom} · <a href="${v.source_url}" target="_blank" rel="noopener">${v.source}</a>
      ${v.annee && v.annee !== "—" ? `(${v.annee})` : ""}</p>
    <button class="bouton" id="partager" type="button">Partager mon score</button>
    <p><button class="lien" id="autre-archive" type="button">Jouer une ancienne carte</button></p>
    ${archive ? `<p class="prochaine">Ancienne carte : elle ne compte pas dans votre série ni vos statistiques.</p>` : `
    <div class="stats">
      <div><b>${s.jouees}</b><span>parties</span></div>
      <div><b>${s.jouees ? Math.round((100 * s.gagnees) / s.jouees) : 0}%</b><span>gagnées</span></div>
      <div><b>${s.serie}</b><span>série</span></div>
    </div>
    <p class="prochaine" id="prochaine"></p>`}`;
  zone.hidden = false;
  $("partager").addEventListener("click", partager);
  $("autre-archive").addEventListener("click", afficherArchives);
  if (!archive) compteARebours();
}

function compteARebours() {
  const el = $("prochaine");
  if (!el) return;
  const maintenant = new Date();
  const demain = new Date(maintenant.getFullYear(), maintenant.getMonth(), maintenant.getDate() + 1);
  const ms = demain - maintenant;
  const h = Math.floor(ms / 36e5), m = Math.floor((ms % 36e5) / 6e4);
  el.textContent = `Nouvelle carte dans ${h} h ${String(m).padStart(2, "0")}`;
  clearTimeout(compteARebours.t);
  compteARebours.t = setTimeout(compteARebours, 30e3);
}

// ---------------------------------------------------------------------------
// Thèmes : le joueur voit toutes les réponses possibles, rangées par thème
// ---------------------------------------------------------------------------
let themeOuvert = null;
// Une couleur pastel par thème (dans l'ordre des thèmes)
const PASTELS = ["#fff0b3", "#d8f3dc", "#ffe0e9", "#ffd6e0", "#e0ecff", "#ffe5cc", "#d9f7f0",
                 "#ece4ff", "#ffeccc", "#dff6ff", "#e8e8f8", "#e3f9d6", "#ffe1d6"];
const couleurTheme = (id) => PASTELS[D.themes.findIndex((t) => t.id === id) % PASTELS.length];

function afficherThemes() {
  const grille = $("themes");
  grille.innerHTML = "";
  D.themes.forEach((t) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "theme";
    b.style.setProperty("--c", couleurTheme(t.id));
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", themeOuvert === t.id ? "true" : "false");
    b.textContent = t.nom;
    b.addEventListener("click", () => {
      themeOuvert = themeOuvert === t.id ? null : t.id;
      afficherThemes();
    });
    grille.appendChild(b);
  });

  const choix = $("choix");
  choix.innerHTML = "";
  choix.hidden = !themeOuvert;
  if (!themeOuvert) return;
  choix.style.setProperty("--c", couleurTheme(themeOuvert));
  D.liste
    .filter((v) => v.theme === themeOuvert)
    .forEach((v) => {
      const b = document.createElement("button");
      b.type = "button";
      const deja = partie.essais.includes(v.id);
      b.textContent = deja ? `${v.court} · ${scoreDe(v.id).pct}%` : v.court;
      b.title = v.nom;
      b.disabled = deja;
      b.addEventListener("click", () => proposer(v.id));
      choix.appendChild(b);
    });
}

function afficherTout() {
  const restants = ESSAIS_MAX - partie.essais.length;
  $("zone-saisie").hidden = partie.fini;
  // Essais restants sous forme de pastilles
  $("vies").innerHTML = Array.from({ length: ESSAIS_MAX },
    (_, i) => `<span class="${i < restants ? "" : "perdue"}"></span>`).join("");
  $("vies").setAttribute("aria-label", `${restants} essais restants`);
  if (!partie.fini) afficherThemes();
  afficherIndices();
  afficherEssais();
  afficherFin();
}

// ---------------------------------------------------------------------------
// Démarrage
// ---------------------------------------------------------------------------
async function demarrer() {
  try {
    await charger();
  } catch (e) {
    document.querySelector("main").innerHTML =
      `<p class="message">Impossible de charger les données (${e.message}).<br>
       Ouvrez la page via un serveur web local : <code>python -m http.server</code> dans le dossier web/.</p>`;
    return;
  }
  ({ n: jour, archive } = numeroDuJour());
  const code = D.planning.jours[jour - 1];
  if (!code) {
    document.querySelector("main").innerHTML =
      `<p class="message">Pas de carte pour ce jour (n°${jour}). Revenez bientôt !</p>`;
    return;
  }
  mystere = decoder(code, jour);
  $("numero").innerHTML = archive
    ? `n°${jour} · ${dateDuJour(jour).toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}
       · <a href="./">carte du jour</a>`
    : `n°${jour}`;
  $("bouton-archives").addEventListener("click", afficherArchives);
  partie = chargerPartie() || { essais: [], fini: false, gagne: false, indices: [] };
  // Anciennes sauvegardes : « indices » était un nombre (indices ouverts dans l'ordre).
  if (typeof partie.indices === "number") {
    partie.indices = Array.from({ length: Math.min(partie.indices, 1) }, (_, i) => i);
  }
  partie.indices = partie.indices.filter((k) => k < INDICES.length && (k !== 1 || partie.proche));

  // Les valeurs de la carte mystère ne s'affichent qu'une fois la partie finie.
  dessinerCarte($("carte-mystere"), mystere, { montrerValeurs: () => partie.fini });
  document.querySelector(".degrade i").style.background =
    `linear-gradient(to right, ${RAMPE.join(",")})`;

  // Aide : bouton « ? », et ouverture automatique à la toute première visite.
  $("bouton-aide").addEventListener("click", () => $("aide").showModal());
  if (!localStorage.getItem("lcm-vu")) {
    localStorage.setItem("lcm-vu", "1");
    $("aide").showModal();
  }

  $("saisie").addEventListener("input", afficherSuggestions);
  $("saisie").addEventListener("keydown", clavier);
  $("saisie").addEventListener("blur", () => setTimeout(() => ($("suggestions").hidden = true), 100));
  afficherTout();
}

demarrer();
