# Journal — serveur MCP de MyFinance

Cahier des charges : `PROMPT-MCP.md` (non commité). Branche : `mcp-server`, partie de `main`
(`phase-5-masquage` y est déjà fusionnée). Rien n'est poussé, fusionné ni déployé.

## État

| Étape | Statut | Commits |
|---|---|---|
| Plan | fait | (ce fichier) |
| A. `keywordFor()` : mots vides FR/EN | fait | voir `git log` |
| B0. Extraction `lib/core` (lot 1) | fait | voir `git log` |
| B. OAuth + outils de lecture | fait | voir `git log` |
| C. Outils d'écriture + annulation | fait | voir `git log` |
| Docs (`docs/mcp.md`) + essai local + `RECAP-MCP.md` | fait | voir `git log` |
| Fusion + déploiement (demandés le 18/12) | fait | `main` = `d086d8e` |
| Lot 2 : extraction `lib/core` (règles, virements) | fait | voir `git log` |
| Lot 2 : outils règles + virements internes | fait | voir `git log` |
| `create_rule` (demandé le 18/12) | fait | voir `git log` |

Point de reprise : **terminé** (lot 2 et `create_rule` en production).

## Plan (une page)

**Paquets** (versions alignées sur Better Auth 1.7.30 installé, aucune mise à jour majeure) :
`@better-auth/mcp@1.7.30` (fournit `mcp()`, serveur OAuth 2.1 + métadonnées RFC 9728 + `requireMcpAuth`),
`@better-auth/oauth-provider@1.7.30` (dépendance de `mcp()`, helpers de découverte et de consentement),
`@better-auth/cimd@1.7.30` (Client ID Metadata Documents), `@modelcontextprotocol/server@2.x`
(le paquet SDK que `@better-auth/mcp` utilise, v2 avec `createMcpHandler`).

**A.** `keywordFor()` saute aussi une liste de mots vides français et anglais (votre, notre, pour,
avec, chez, mon, ma, des, the, your, with…). Liste séparée de `NOISE` pour ne pas changer les
signatures des échéances (`signatureFor`, `shortName`). Tests ajoutés.

**B0. `lib/core/`** (commit séparé, tests existants au vert) :
- `lib/core/transactions.ts` : `loadTransactions(userId)` (lignes sérialisées comme l'écran),
  `setCategory(userId, type, ids, category, tx?)` (cœur de `bulkSetCategory`, même validation).
- `lib/core/categories.ts`, `lib/core/accounts.ts` : lectures par `userId`.
- `bulkSetCategory` appelle `setCategory` après `requireUserId()`. Aucun changement de comportement.

**B. OAuth + lecture**
- `lib/auth.ts` : `jwt()` + `mcp({ resource: <BETTER_AUTH_URL>/api/mcp, scopes: read, write,
  offline_access…, loginPage: /login, consentPage: /oauth/consent })` + `cimd()`. DCR coupé par défaut.
- Migration Prisma (tables `jwks`, `oauthClient`, `oauthAccessToken`, `oauthRefreshToken`,
  `oauthConsent`, `oauthResource`, `oauthClientResource`, `oauthClientAssertion`) avec `down.sql`.
- Routes `.well-known` (authorization server, openid-configuration, protected resource).
- Page de consentement `/oauth/consent` : `read` coché, `write` décoché par défaut.
- `/settings` : liste des accès (client, scopes, date) et bouton Révoquer (supprime le
  consentement + jetons de rafraîchissement + jetons d'accès stockés).
- `app/api/mcp/route.ts` : `requireMcpAuth` (signature, émetteur, audience, expiration) puis
  `lib/mcp/access.ts` vérifie en base que le consentement (user, client) existe toujours et
  intersecte ses scopes avec ceux du jeton → révocation immédiate malgré les JWT. Limite de débit
  par accès (fenêtre glissante en mémoire). Aucun jeton ni libellé dans les logs.
- `lib/mcp/server.ts` : fabrique `McpServer` par requête ; outils d'écriture enregistrés
  seulement si scope `write` et `MCP_READ_ONLY` ≠ `true`.
- Outils de lecture : `list_transactions`, `get_summary`, `list_categories`, `list_accounts`,
  `list_recent_changes` (la table `McpChange` est créée dès B pour que l'outil existe).
- Tests : chaque outil, chiffres = selectors, isolation, accès révoqué/expiré, `read` sans écriture.

**C. Écriture + annulation**
- `bulk_update_category` (aperçu → `preview_token` aléatoire, stocké haché en base, usage unique,
  10 min, lié à user + client + ids + catégorie + `updatedAt` des lignes ; > 500 lignes refusé ;
  aucune règle). Voir décisions 16 à 21.
- `undo_change` (compare l'état actuel à `after`, sinon `STALE` sans rien toucher).
- Journal `McpChange` écrit dans la même transaction que le changement.
- Tests : `MCP_READ_ONLY`, `dry_run`, jetons réutilisés/expirés/d'un autre user, ligne modifiée
  après l'aperçu, > 500, aucune `CategoryRule`, undo exact et undo refusé.

**Fin** : `docs/mcp.md`, script d'essai local du parcours OAuth + appel de chaque outil,
`RECAP-MCP.md`.

## Plan du lot 2 (demandé le 18/12, après la mise en production)

- **Extraction** (commit à part, tests au vert) : `lib/core/transfers.ts` (`loadTransfers`,
  `decideTransfer`, `removeTransfer`, cœur de `decide()` et `removeTransfer` des Server Actions,
  qui les appellent après `requireUserId()`), `lib/core/rules.ts` (`loadRules`). `getUserData`
  les appelle aussi. Aucun changement de comportement.
- `list_rules` (lecture) : mot-clé, catégorie, type, nombre de transactions de ce type dont le
  libellé contient le mot-clé (même correspondance que le catégoriseur), dont combien sont dans
  une autre catégorie, et des signaux de règle absurde : mot grammatical ou bancaire seul
  (`votre`, `vir`), catégorie qui n'existe plus, aucune transaction touchée. Règles de
  l'utilisateur seulement (les règles intégrées ne se modifient pas).
- `list_internal_transfers` (lecture) : paires proposées (`findTransferCandidates`, mêmes
  entrées que l'écran), confirmées et écartées, avec les deux jambes (date, libellé, montant,
  compte). Filtre de statut et de période ; nombres exacts par statut, jamais de troncature muette.
- `confirm_internal_transfer`, `reject_internal_transfer` (écriture) : `decideTransfer`, journalisé
  dans `McpChange` (avant = décision précédente ou rien, après = décision enregistrée, dates
  comprises), dans la même transaction.
- `undo_internal_transfer` (écriture) : `removeTransfer`, journalisé.
- `undo_change` sait aussi défaire ces entrées : compare l'état actuel de la paire à `after`, sinon
  `STALE` sans rien toucher ; remet `before` exactement (statut, dates, même id).
- `create_rule` : non codé dans le lot 2 ; codé ensuite à la demande (décision 26).
- Tests : isolation entre utilisateurs, refus (`NOT_FOUND`, montants différents, jambe déjà liée),
  journal, annulation exacte et `STALE`, aucune `CategoryRule` créée, accès `read` sans écriture.

## Décisions

1. **Base de travail** : `main`, car `phase-5-masquage` y est déjà fusionnée.
2. **Mots vides dans une liste à part** (`STOP_WORDS`), utilisée par `keywordFor()` seulement :
   les ajouter à `NOISE` aurait changé les signatures et noms courts des échéances (phase 5).
3. **Paquets OAuth** : `@better-auth/mcp` + `@better-auth/oauth-provider` + `@better-auth/cimd`
   en 1.7.30, compatibles avec Better Auth 1.7.30 installé. Autres options écartées : passer à
   1.8 bêta (instable), ou coder un serveur OAuth à la main (risqué).
4. **SDK MCP** : `@modelcontextprotocol/server` v2 (celui que `@better-auth/mcp` cible), pas
   `@modelcontextprotocol/sdk` v1.
5. **Révocation malgré les JWT** : les jetons d'accès MCP sont des JWT non révocables en eux-mêmes.
   Chaque requête vérifie donc en base que le consentement existe encore ; révoquer dans /settings
   supprime le consentement (refus immédiat) et les jetons de rafraîchissement.

6. **ESLint** : lancé sur `app lib tests components` (ou `eslint . --ignore-pattern .claude`) : les
   seules erreurs du `eslint` nu viennent de copies de travail dans `.claude/worktrees` (hors projet).
7. **Lectures dans `lib/core`** : l'app n'a pas de Server Action de lecture (tout passe par
   `getUserData`). `getUserData` appelle donc les mêmes `loadIncomes/loadExpenses/loadCategories/
   loadAccounts` que le MCP, pour que les chiffres sortent des mêmes lignes.

8. **Scopes** : `read`, `write`, `offline_access` (rafraîchissement). Pas d'`openid` : inutile pour
   MCP ; la découverte passe par RFC 8414. Types d'autorisation limités à `authorization_code` et
   `refresh_token` (pas de `client_credentials` : tout accès appartient à un utilisateur).
9. **Inscription des clients** : CIMD seulement. La DCR reste coupée (option `MCP_ALLOW_DCR=true`
   pour l'activer si claude.ai ne passe pas par CIMD lors de l'essai ; voir `RECAP-MCP.md`).
10. **Protocole MCP** : `createMcpHandler(..., { legacy: "stateless" })` : accepte la révision
    2026-07-28 et les clients 2025 sans session. `legacy: "reject"` (conseillé par le README de
    `@better-auth/mcp`) aurait pu exclure des clients encore en 2025. POST seulement.
11. **Limite de débit** : 60 requêtes/min par accès (utilisateur + client), en mémoire
    (`MCP_RATE_LIMIT_PER_MINUTE`). Suffit pour une seule instance (Coolify, un conteneur).
12. **Budgets dans `get_summary`** : budget mensuel × nombre de mois calendaires touchés par la
    période (le mois en cours par défaut, donc identique à l'écran).
13. **Révocation** : supprime le consentement + jetons d'accès/rafraîchissement de l'utilisateur pour
    ce client ; le client lui-même reste (partagé par tous les utilisateurs de cet assistant).
14. **Connexion pendant OAuth** : `/login` ne renvoie plus vers le tableau de bord si une requête
    OAuth signée est en cours ; le lien « Créer un compte » garde la requête.
15. **Essai local** : `scripts/mcp-smoke.mjs` joue le parcours de Claude Code (son document CIMD
    public, redirection loopback) contre le serveur de dev, avec un utilisateur jetable supprimé à la
    fin, et le client MCP officiel (`@modelcontextprotocol/client`, dépendance de dev).

16. **`preview_token`** : 32 octets aléatoires ; seule son empreinte SHA-256 est stockée
    (`McpPreview`). Lié aussi au client OAuth : un autre assistant du même utilisateur ne peut pas
    appliquer l'aperçu. Le jeton est brûlé avant l'écriture, même si celle-ci est ensuite refusée
    (`STALE`) : il faut refaire un aperçu.
17. **Concurrence** : chaque ligne est déplacée par une mise à jour conditionnelle
    (`id`, `userId`, catégorie et `updatedAt` vus à l'aperçu). Une seule ligne changée entre-temps
    → `STALE`, la transaction entière est annulée. `setCategory` n'est pas réutilisé ici pour cette
    raison ; il reste le cœur de `bulkSetCategory` (écran).
18. **Sélection** : soit `ids` (1 à 500), soit au moins un filtre ; jamais « tout ». Un id introuvable
    (ou d'un autre utilisateur) fait refuser tout l'appel (`NOT_FOUND`, liste des ids).
    Le filtre sur la catégorie actuelle s'appelle `current_category` pour ne pas le confondre avec
    `category` (la cible).
19. **Plus de 500 lignes** : `TOO_MANY_ROWS` avec le nombre exact, rien n'est tronqué.
20. **`undo_change`** : rétablit la catégorie et le `updatedAt` exact d'avant (l'état redevient
    identique), puis journalise l'annulation comme un nouveau `McpChange` : on peut donc refaire
    (annuler l'annulation). Refus `STALE` sans rien toucher si une ligne ne correspond plus à `after`.
21. **Essai local** : le serveur de dev doit être relancé après `prisma generate` (client Prisma en
    cache) ; sinon les nouveaux modèles sont absents (`TypeError`, vu pendant l'essai).

22. **Revue avant production** (après fusion) : 4 défauts confirmés, corrigés dans un commit à part.
    `clientPrivileges: () => false` : sans lui, tout compte pouvait créer un client OAuth par
    `/oauth2/create-client` (qui ignore le réglage DCR) avec un nom choisi, aide au hameçonnage ;
    la page de consentement et /settings n'affichent plus le `client_uri` déclaré, seulement l'hôte
    vérifié du `client_id` CIMD. Une recherche vide après normalisation (`€`, `スーパー`) est
    refusée (`INVALID_SEARCH`) au lieu de tout sélectionner. Annuler une annulation remet le
    changement d'origine en vigueur (`undoneAt` effacé). La limite de débit compte chaque message
    d'un lot JSON-RPC.

23. **Lot 2, statut affiché** : l'app stocke `dismissed`, les outils disent `rejected` (comme
    `reject_internal_transfer`). Redécider une paire déjà dans ce statut ne change ni ne journalise
    rien (`unchanged: true`).
24. **Annulation d'une décision de virement** : écritures conditionnelles (statut + `updatedAt`
    attendus dans le WHERE), donc une décision prise entre-temps n'est jamais écrasée (`STALE`).
    Remettre une paire « confirmée » exige encore deux opérations existantes de même montant.
25. **Droit Écriture élargi** : il couvre aussi les virements internes ; le texte du consentement
    (9 langues) le dit. Les accès déjà accordés gardent leur droit Écriture.
26. **`create_rule`** (demandé explicitement, ce qui lève pour ce seul outil « aucun outil MCP ne
    crée de règle ») : droits Écriture + Règles (décision 27), aperçu par défaut, crée seulement la
    règle demandée.
    Jamais de remplacement (`RULE_EXISTS` si une règle existe pour ce mot-clé avec une autre
    catégorie, `unchanged` si c'est la même), aucune transaction touchée, jamais
    `learnFromCorrections`. Refus des mots-clés de moins de 3 caractères (normalisés) ou faits
    seulement de mots grammaticaux ou bancaires (`isGrammarKeyword`, comme les alertes de
    `list_rules`). Création par `createMany … skipDuplicates` (ON CONFLICT DO NOTHING) : une
    collision ne fait pas échouer la transaction ; deux appels simultanés créent une seule règle et
    un seul changement. Journal `{ kind: "rule", rule }` ; l'annulation supprime la règle seulement
    si elle est exactement celle créée (type, mot-clé, catégorie, `updatedAt`), sinon `STALE` ;
    annuler l'annulation la recrée avec le même id et les mêmes dates si aucune règle n'occupe ce
    mot-clé et si la catégorie existe encore. Annotations : `destructiveHint: false`,
    `idempotentHint: true` (elle ne fait qu'ajouter).
27. **Droit `rules` à part** (revue : défaut confirmé) : le consentement déjà donné à Écriture
    disait « Aucune règle n'est jamais créée » ; étendre `write` aurait donné `create_rule` sans
    nouveau consentement. `rules` n'a d'effet qu'avec `write` (`resolveAccess`), case décochée et
    inactive tant qu'Écriture n'est pas cochée ; le texte d'Écriture devient « Ce droit seul ne
    crée jamais de règle » (vrai pour les anciens accès). Better Auth refuse à `/authorize` un
    scope absent de `oauthClient.scopes` (figé à l'inscription CIMD) et la ressource MCP est
    semée une fois (`insertOnly`) : migration de données qui ajoute `rules` là où `write` est.
    Aussi : refus des mots-clés sans vrai mot (dates, références), et l'aperçu dit quelles
    transactions iraient à une règle prioritaire (`would_get_category`, même catégoriseur que
    l'import, règles dans l'ordre où l'app les charge).

## Blocages

Aucun pour l'instant.
