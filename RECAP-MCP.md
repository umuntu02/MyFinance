# Récap — serveur MCP de MyFinance (nuit du 17 au 18 décembre 2026)

Branche `mcp-server`, partie de `main`. **Rien n'est poussé, fusionné ni déployé**, et la base de
production n'a pas été touchée : seules la base locale et la base de test ont servi.
Détail des choix : `MCP-JOURNAL.md`. Mode d'emploi : `docs/mcp.md`.

## Ce qui est fait

| Étape | Commit | Contenu |
|---|---|---|
| A | `515e865` | `keywordFor()` ne retient plus un mot vide français ou anglais (votre, notre, pour, avec, chez, des, the, your, with…) comme mot-clé de règle. Liste à part de `NOISE` : signatures et noms courts des échéances inchangés. |
| B0 | `d955bd5` | Extraction du lot 1 dans `lib/core/` (`userId` en premier) : `loadIncomes/loadExpenses`, `loadCategories`, `loadAccounts`, `setCategory`, `findTransactions`. `bulkSetCategory` et `getUserData` les appellent. Aucun changement de comportement. |
| B | `66288d1` | Serveur OAuth 2.1 (Better Auth `mcp()` + CIMD + JWT), découverte RFC 9728 / RFC 8414, page de consentement (`read` coché, `write` décoché), liste et révocation des accès dans `/settings` (9 langues), route `/api/mcp`, 5 outils de lecture, limite de débit, migration `20261218033923_mcp_server` (+ `down.sql`). |
| C | `c8baa5d` | `bulk_update_category` (aperçu → `preview_token` à usage unique, 10 min, lié à l'utilisateur, au client, aux lignes et à la catégorie ; refus si une ligne a changé ; refus au-delà de 500 lignes) et `undo_change` (compare à `after`, sinon `STALE`). Journal `McpChange` avant/après. `MCP_READ_ONLY`. Migration `20261218035343_mcp_preview` (+ `down.sql`). |
| Docs | (ce commit) | `docs/mcp.md`, variables MCP dans `.env.example`, ce récap. |

Outils exposés : `list_transactions`, `get_summary`, `list_categories`, `list_accounts`,
`list_recent_changes` (lecture) ; `bulk_update_category`, `undo_change` (écriture). Annotations
`readOnlyHint` / `destructiveHint` sur chacun. Aucun outil n'appelle `learnFromCorrections` et
seul `create_rule` (ajouté ensuite, voir plus bas) crée une règle, celle demandée (vérifié par
test : zéro `CategoryRule` après les autres écritures et leurs annulations).

## Résultats des tests

- `npx tsc --noEmit` : OK.
- `npx eslint app lib components tests scripts` : OK.
- `npm test` : **210 tests, tous verts** (170 avant ; +1 mots vides, +15 lecture, +10 OAuth/route,
  +14 écriture).
- Essai local de bout en bout `node scripts/mcp-smoke.mjs` contre `npm run dev` : **toutes les
  vérifications passent** — découverte, 401 + `resource_metadata`, authorize avec le document CIMD
  public de Claude Code, page de consentement, jetons, les 5 outils de lecture, refus d'écriture en
  lecture seule, rafraîchissement, révocation immédiate (401) et rafraîchissement refusé, puis accès
  lecture + écriture : aperçu, application, vérification, annulation, aucune règle créée.
  Le script crée un utilisateur jetable et le supprime à la fin ; il refuse toute base non locale.

## Décisions principales (et pourquoi)

1. **Partir de `main`** : `phase-5-masquage` y est déjà fusionnée.
2. **Paquets Better Auth 1.7.30** (`@better-auth/mcp`, `oauth-provider`, `cimd`) alignés sur la
   version installée, plutôt qu'une 1.8 bêta ou un serveur OAuth fait main.
3. **Révocation immédiate malgré les JWT** : chaque requête vérifie en base que le consentement
   existe encore et croise ses scopes avec ceux du jeton.
4. **CIMD seulement, DCR coupée** (`MCP_ALLOW_DCR=true` pour l'ouvrir si besoin, voir Blocages).
5. **Protocole** : `legacy: "stateless"`, pour accepter la révision 2026-07-28 et les clients 2025.
6. **Limite de débit** 60/min par accès, en mémoire (une seule instance sur Coolify).
7. **`preview_token`** aléatoire, seule son empreinte est stockée ; brûlé avant l'écriture même si
   elle est refusée ; mises à jour conditionnelles par ligne (catégorie + `updatedAt` vus à
   l'aperçu) pour détecter tout changement concurrent.
8. **`undo_change`** rétablit aussi le `updatedAt` exact, et l'annulation est elle-même journalisée
   (donc on peut refaire).
9. **Sélection** par `ids` ou par au moins un filtre, jamais « tout » ; un id introuvable fait
   refuser tout l'appel.

Liste complète (21 décisions) dans `MCP-JOURNAL.md`.

## Blocages et ce que tu dois faire

Aucun blocage pendant la nuit. Points qui dépendent de toi :

- **Essai réel dans claude.ai / Claude Desktop / Claude Code** sur une préproduction HTTPS : non
  fait (il faut ton compte et un déploiement). Étapes ci-dessous.
- **Si claude.ai n'utilise pas CIMD** avec ce serveur (erreur à la connexion du connecteur, du type
  « client inconnu » ou « inscription impossible ») : mettre `MCP_ALLOW_DCR=true` sur la
  préproduction, redéployer, réessayer. C'est un choix de sécurité à faire en connaissance de
  cause : n'importe qui peut alors inscrire un client OAuth (il lui faudra quand même ton
  consentement pour accéder à tes données).

## Points non vérifiés

- Connexion réelle depuis claude.ai, Claude Desktop et Claude Code sur HTTPS (seul le parcours de
  Claude Code en local a été joué, avec son vrai document CIMD).
- Comportement de claude.ai avec la révision MCP 2026-07-28 face au mode `legacy: "stateless"`.
- Rendu visuel de la page de consentement et de la section « Assistants IA (MCP) » de `/settings`
  dans un navigateur (le HTML de la page de consentement est vérifié par le script ; la liste et
  la révocation sont testées côté serveur, pas à l'écran).
- Limite de débit en mémoire : ne tient pas sur plusieurs instances (sans objet tant qu'il n'y a
  qu'un conteneur).
- Les traductions des 8 langues autres que le français et l'anglais sont faites par moi, à relire.

## Lot 2 (fait le 18 décembre, après la mise en production)

`list_rules`, `list_internal_transfers`, `confirm_internal_transfer`, `reject_internal_transfer`,
`undo_internal_transfer`, et `undo_change` étendu aux décisions sur les virements. Détails :
« Plan du lot 2 » dans `MCP-JOURNAL.md`. Le droit Écriture couvre désormais aussi les virements
internes : le texte de la page de consentement le dit.

## `create_rule` (demandé le 18 décembre)

Ajoute une règle que l'utilisateur demande : aperçu par défaut (mot-clé normalisé, transactions
existantes touchées), puis création avec `dry_run: false`. Ne remplace ni ne modifie jamais une
règle (`RULE_EXISTS`), ne change aucune transaction, n'appelle jamais `learnFromCorrections`.
Refuse un mot-clé de moins de 3 caractères ou fait seulement de mots grammaticaux ou bancaires.
Journalisé ; `undo_change` supprime la règle si elle n'a pas changé depuis, et annuler cette
annulation la remet (même id, mêmes dates). La règle d'origine « aucun outil MCP ne crée de règle »
est levée sur demande pour ce seul outil.

Droit à part **`rules`** (case « Règles », décochée, seulement avec Écriture) : l'ancien texte
d'Écriture promettait « Aucune règle n'est jamais créée », donc les accès déjà accordés ne
reçoivent pas `create_rule` ; il faut reconnecter et cocher Règles. Migration de données
`20261218160000_mcp_rules_scope` (avec `down.sql`) : ajoute `rules` aux clients OAuth et à la
ressource MCP qui ont `write` (sinon `invalid_scope` à la reconnexion de claude.ai). L'aperçu dit
aussi quelles transactions iraient à une règle prioritaire.

## Essai sur préproduction (au réveil)

1. Déployer la branche `mcp-server` sur une préproduction HTTPS publique avec sa propre base
   (jamais la production). Variables : `BETTER_AUTH_URL=https://<préprod>` (l'URL publique exacte,
   sans `/` final) ; laisser `MCP_RESOURCE_URL`, `MCP_READ_ONLY`, `MCP_ALLOW_DCR` vides.
   Le build lance `prisma migrate deploy`, qui applique les deux migrations MCP.
2. Vérifier la découverte :

   ```bash
   curl -s https://<préprod>/.well-known/oauth-protected-resource/api/mcp
   ```

   `resource` doit valoir exactement `https://<préprod>/api/mcp`.

   ```bash
   curl -s -i -X POST https://<préprod>/api/mcp
   ```

   Doit répondre 401 avec `WWW-Authenticate: Bearer … resource_metadata=…`.
3. **claude.ai** : Paramètres → Connecteurs → Ajouter un connecteur personnalisé, URL
   `https://<préprod>/api/mcp`, champs OAuth avancés vides → Se connecter → se connecter à
   MyFinance → consentement (laisser Écriture décochée d'abord) → Autoriser.
   Demander : « Résume mes dépenses de ce mois par catégorie », puis « liste mes 10 dernières
   transactions ». Comparer avec l'écran.
4. Dans `/settings` → Assistants IA (MCP) : l'accès apparaît avec « Lecture ». Révoquer, puis
   redemander quelque chose dans claude.ai : refus attendu. Reconnecter avec **Écriture** cochée.
5. Écriture : « Range dans Courses toutes les dépenses Carrefour de novembre ». Claude doit montrer
   l'aperçu (nombre, exemples) avant d'appliquer. Vérifier à l'écran, puis « annule ce
   changement » et vérifier le retour exact. Contrôler qu'aucune règle n'a été créée (page `/rules`).
6. **Claude Desktop** : le connecteur du compte doit y apparaître ; refaire une lecture.
7. **Claude Code** :

   ```bash
   claude mcp add --transport http myfinance-preprod https://<préprod>/api/mcp
   ```

   puis `/mcp` → `myfinance-preprod` → Authenticate, et une lecture.
8. Si l'étape 3 échoue à l'inscription du client : voir Blocages (`MCP_ALLOW_DCR=true`).

## Fusion et déploiement

1. Relire les 5 commits (`git log main..mcp-server`) ; `PROMPT-MCP.md`, `RECAP-NUIT.md` et
   `.claude/` ne sont pas commités, volontairement.
2. Fusionner `mcp-server` dans `main`, pousser. Coolify reconstruit : `prisma migrate deploy`
   applique `20261218033923_mcp_server` puis `20261218035343_mcp_preview` (création de tables
   nouvelles seulement ; aucune table existante n'est modifiée).
3. En production, `BETTER_AUTH_URL` doit être l'URL HTTPS publique ; ajouter le connecteur avec
   `https://<domaine>/api/mcp`. Pour démarrer prudemment : `MCP_READ_ONLY=true`, puis l'enlever.
4. Retour arrière si besoin : redéployer le commit précédent, puis (facultatif) jouer les
   `down.sql` dans l'ordre `20261218035343_mcp_preview` puis `20261218033923_mcp_server`, et
   supprimer leurs lignes de `_prisma_migrations`.
