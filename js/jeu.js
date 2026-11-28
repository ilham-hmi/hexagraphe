/* La Carte Mystère — logique du jeu.
 *
 * Lit les fichiers produits par pipeline/build.py (dossier data/),
 * dessine les cartes avec D3 et garde la partie dans le navigateur
 * (localStorage). Aucun serveur nécessaire.
 *
 * Astuce de test : ajoutez ?jour=5 à l'adresse pour jouer le puzzle n°5
 * (les parties d'archive ne comptent pas dans les statistiques).
 */
"use strict";

const ESSAIS_MAX = 6;
const CLE_PLANNING = "carte-mystere";          // identique à pipeline/build.py
// Indices : débloqués après N mauvaises réponses.
const INDICES = [
  { apres: 2, titre: "Catégorie" },
  { apres: 3, titre: "Valeur la plus haute" },
  { apres: 4, titre: "Valeur la plus basse" },
];
// Rampe bleue mono-teinte (clair = faible, foncé = élevé), lisible par les daltoniens.
const RAMPE = ["#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#2a78d6", "#1c5cab", "#104281", "#0d366b"];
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
  const lire = (f) => fetch(`data/${f}`).then((r) => {
    if (!r.ok) throw new Error(`${f} : ${r.status}`);
    return r.json();
  });
  const [geo, catalogue, valeurs, correlations, planning] = await Promise.all([
    lire("departements.geojson"), lire("catalogue.json"), lire("valeurs.json"),
    lire("correlations.json"), lire("planning.json"),
  ]);
  D.catalogue = Object.fromEntries(catalogue.map((v) => [v.id, v]));
  D.liste = catalogue;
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
let jour, mystere, archive, partie;

function numeroDuJour() {
  const p = new URLSearchParams(location.search).get("jour");
  if (p) return { n: parseInt(p, 10), archive: true };
  const [a, m, j] = D.planning.debut.split("-").map(Number);
  const debut = new Date(a, m - 1, j);
  const auj = new Date();
  const aujMinuit = new Date(auj.getFullYear(), auj.getMonth(), auj.getDate());
  return { n: Math.round((aujMinuit - debut) / 864e5) + 1, archive: false };
}

const clePartie = () => `lcm-partie-${jour}`;
function sauver() { localStorage.setItem(clePartie(), JSON.stringify(partie)); }
function chargerPartie() {
  try { return JSON.parse(localStorage.getItem(clePartie())) || null; } catch { return null; }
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
      // Chaque mot tapé doit être le début d'un mot du nom ou de la catégorie
      // (« ag » → agriculture), ou, s'il fait 4 lettres ou plus, apparaître
      // n'importe où (« soleil » → ensoleillement).
      const texte = sansAccents(`${v.nom} ${v.categorie}`);
      const motsCible = texte.split(/[\s'’()\-]+/);
      const debut = (m) => motsCible.some((c) => c.startsWith(m));
      if (!mots.every((m) => debut(m) || (m.length >= 4 && texte.includes(m)))) return null;
      // Classement : début du nom, puis début d'un mot, puis milieu de mot.
      const score = sansAccents(v.nom).startsWith(mots[0]) ? 0 : mots.every(debut) ? 1 : 2;
      return { v, score };
    })
    .filter(Boolean)
    .sort((a, b) => a.score - b.score || a.v.nom.localeCompare(b.v.nom, "fr"))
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
    li.innerHTML = `<span>${v.nom}</span><span class="cat">${v.categorie}</span>`;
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
function proposer(id) {
  if (partie.fini || partie.essais.includes(id)) return;
  partie.essais.push(id);
  if (id === mystere) { partie.fini = true; partie.gagne = true; }
  else if (partie.essais.length >= ESSAIS_MAX) { partie.fini = true; partie.gagne = false; }
  if (partie.fini) enregistrerStats(partie.gagne, partie.essais.length);
  sauver();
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

function afficherEssais() {
  const ol = $("essais");
  $("titre-essais").hidden = partie.essais.length === 0;
  ol.innerHTML = "";
  // Du plus récent au plus ancien.
  [...partie.essais].reverse().forEach((id) => {
    const v = D.catalogue[id];
    const { pct, inverse } = scoreDe(id);
    const li = document.createElement("li");
    li.className = "essai" + (id === mystere ? " trouve" : "");
    li.innerHTML = `
      <div class="entete-essai">
        <span class="nom">${v.nom}</span>
        <span class="score">${carre(id)} ${pct} %</span>
      </div>
      <div class="barre"><i style="width:${pct}%"></i></div>
      <div class="detail">${v.categorie}${inverse ? '<span class="tag">↔ inversée</span>' : ""}</div>
      <svg role="img" aria-label="Carte : ${v.nom}"></svg>`;
    ol.appendChild(li);
    dessinerCarte(li.querySelector("svg"), id, { montrerValeurs: true });
  });
}

function texteIndice(k) {
  const v = D.catalogue[mystere];
  const vals = D.valeurs[mystere];
  if (k === 0) return `Catégorie : ${v.categorie}`;
  const i = k === 1 ? d3.maxIndex(vals) : d3.minIndex(vals);
  return `${k === 1 ? "Plus haut" : "Plus bas"} : ${D.deps[i].nom}`;
}

function afficherIndices() {
  const zone = $("indices");
  zone.innerHTML = "";
  if (partie.fini) return;
  const erreurs = partie.essais.length;
  INDICES.forEach((ind, k) => {
    const b = document.createElement("button");
    b.type = "button";
    if (k < partie.indices) {
      b.className = "indice revele";
      b.textContent = "💡 " + texteIndice(k);
      b.disabled = true;
    } else if (erreurs >= ind.apres && k === partie.indices) {
      b.className = "indice dispo";
      b.textContent = `💡 Indice : ${ind.titre.toLowerCase()}`;
      b.addEventListener("click", () => { partie.indices++; sauver(); afficherIndices(); });
    } else {
      b.className = "indice";
      b.textContent = `🔒 ${ind.titre} (après ${ind.apres} essais)`;
      b.disabled = true;
    }
    zone.appendChild(b);
  });
}

function texteDePartage() {
  const carres = partie.essais.map((id) =>
    id === mystere ? "🟩" : `${carre(id)} ${scoreDe(id).pct}%`).join(" ");
  const bilan = partie.gagne
    ? `trouvée en ${partie.essais.length} essai${partie.essais.length > 1 ? "s" : ""}`
    : "pas trouvée ❌";
  const indices = partie.indices ? ` (💡×${partie.indices})` : "";
  return `Carte mystère n°${jour} 🗺️\n${carres}\n${bilan}${indices}\n${location.origin}${location.pathname}`;
}

async function partager() {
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
  zone.innerHTML = `
    <h2 class="resultat ${partie.gagne ? "gagne" : "perdu"}">
      ${partie.gagne ? "Bravo, trouvé !" : "Perdu… c'était :"}</h2>
    <p class="reponse">${v.nom}</p>
    <p class="explication">${v.explication}</p>
    <p class="source">Source : <a href="${v.source_url}" target="_blank" rel="noopener">${v.source}</a>
      ${v.annee && v.annee !== "—" ? `(${v.annee})` : ""} · Unité : ${v.unite}.
      Survolez la carte pour voir les valeurs.</p>
    <button class="bouton" id="partager" type="button">📋 Partager mon résultat</button>
    ${archive ? `<p class="prochaine">Partie d'archive : elle ne compte pas dans vos statistiques.</p>` : `
    <div class="stats">
      <div><b>${s.jouees}</b><span>parties</span></div>
      <div><b>${s.jouees ? Math.round((100 * s.gagnees) / s.jouees) : 0} %</b><span>réussite</span></div>
      <div><b>${s.serie}</b><span>série</span></div>
      <div><b>${s.serieMax}</b><span>record</span></div>
    </div>
    <p class="prochaine" id="prochaine"></p>`}`;
  zone.hidden = false;
  $("partager").addEventListener("click", partager);
  if (!archive) compteARebours();
}

function compteARebours() {
  const el = $("prochaine");
  if (!el) return;
  const maintenant = new Date();
  const demain = new Date(maintenant.getFullYear(), maintenant.getMonth(), maintenant.getDate() + 1);
  const ms = demain - maintenant;
  const h = Math.floor(ms / 36e5), m = Math.floor((ms % 36e5) / 6e4);
  el.textContent = `Prochaine carte dans ${h} h ${String(m).padStart(2, "0")} min.`;
  clearTimeout(compteARebours.t);
  compteARebours.t = setTimeout(compteARebours, 30e3);
}

function afficherTout() {
  const restants = ESSAIS_MAX - partie.essais.length;
  $("zone-saisie").hidden = partie.fini;
  $("essais-restants").textContent =
    `${restants} essai${restants > 1 ? "s" : ""} restant${restants > 1 ? "s" : ""}`;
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
      `<p class="message">Pas de carte mystère pour ce jour (n°${jour}). Revenez bientôt !</p>`;
    return;
  }
  mystere = decoder(code, jour);
  $("numero").textContent = `n°${jour}${archive ? " (archive)" : ""}`;
  partie = chargerPartie() || { essais: [], fini: false, gagne: false, indices: 0 };

  // Les valeurs de la carte mystère ne s'affichent qu'une fois la partie finie.
  dessinerCarte($("carte-mystere"), mystere, { montrerValeurs: () => partie.fini });
  document.querySelector(".degrade i").style.background =
    `linear-gradient(to right, ${RAMPE.join(",")})`;

  $("saisie").addEventListener("input", afficherSuggestions);
  $("saisie").addEventListener("keydown", clavier);
  $("saisie").addEventListener("blur", () => setTimeout(() => ($("suggestions").hidden = true), 100));
  afficherTout();
}

demarrer();
