# Journal — serveur MCP de MyFinance

Cahier des charges : `PROMPT-MCP.md` (non commité). Branche : `mcp-server`, partie de `main`
(`phase-5-masquage` y est déjà fusionnée). Rien n'est poussé, fusionné ni déployé.

## État

| Étape | Statut | Commits |
|---|---|---|
| Plan | fait | (ce fichier) |
| A. `keywordFor()` : mots vides FR/EN | fait | voir `git log` |
| B0. Extraction `lib/core` (lot 1) | fait | voir `git log` |
| B. OAuth + outils de lecture | à faire | |
| C. Outils d'écriture + annulation | à faire | |
| Docs (`docs/mcp.md`) + essai local + `RECAP-MCP.md` | à faire | |

Point de reprise : **B** (OAuth + lecture).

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
- `bulk_update_category` (aperçu → `preview_token` signé HMAC, usage unique en base, 10 min,
  lié à user + ids + catégorie + `updatedAt` des lignes ; > 500 lignes refusé ; aucune règle).
- `undo_change` (compare l'état actuel à `after`, sinon `STALE` sans rien toucher).
- Journal `McpChange` écrit dans la même transaction que le changement.
- Tests : `MCP_READ_ONLY`, `dry_run`, jetons réutilisés/expirés/d'un autre user, ligne modifiée
  après l'aperçu, > 500, aucune `CategoryRule`, undo exact et undo refusé.

**Fin** : `docs/mcp.md`, script d'essai local du parcours OAuth + appel de chaque outil,
`RECAP-MCP.md`.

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

## Blocages

Aucun pour l'instant.
