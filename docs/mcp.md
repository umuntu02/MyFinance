# Serveur MCP de MyFinance

MyFinance expose un serveur MCP pour qu'un assistant IA (claude.ai, Claude Desktop, Claude Code)
lise vos comptes et vous aide à ranger vos dépenses. L'assistant n'agit qu'en votre nom, après
votre accord sur une page de consentement, et seulement sur vos propres données (jamais celles de
l'espace couple de votre partenaire).

- Adresse du serveur : `https://<votre-domaine>/api/mcp` (en local : `http://localhost:3000/api/mcp`).
- Connexion : OAuth 2.1 avec PKCE. Aucun jeton à copier à la main.
- Droits proposés à la connexion :
  - **Lecture** (`read`, toujours accordé) : transactions, résumé d'une période, catégories,
    comptes, règles de catégorisation, virements internes, historique des changements faits par MCP.
  - **Écriture** (`write`, décoché par défaut) : changer la catégorie de transactions, confirmer
    ou écarter des virements internes, et annuler un changement fait par MCP. Ce droit seul ne
    crée jamais de règle.
  - **Règles** (`rules`, décoché par défaut, seulement avec Écriture) : ajouter une règle de
    catégorisation que vous demandez (`create_rule`). Aucun outil MCP ne modifie ni ne supprime de
    règle, ni n'en apprend tout seul.

## Ajouter le connecteur dans claude.ai ou Claude Desktop

claude.ai et Claude Desktop se connectent depuis le cloud d'Anthropic : l'URL doit être **publique
et en HTTPS**. Une adresse `localhost` ne marche pas ici.

1. Dans claude.ai : **Paramètres → Connecteurs → Ajouter un connecteur personnalisé**.
   Claude Desktop utilise les mêmes connecteurs que votre compte claude.ai (même menu dans
   ses paramètres).
2. Nom : `MyFinance`. URL : `https://<votre-domaine>/api/mcp`, exactement (sans `/` final).
   Laissez vides les champs « OAuth Client ID / Secret » des options avancées : MyFinance
   reconnaît Claude par son document d'identité public (CIMD).
3. Cliquez **Se connecter**. Une page MyFinance s'ouvre :
   - connectez-vous si besoin (votre compte MyFinance habituel) ;
   - la page de consentement montre l'assistant, l'adresse de retour et les droits ;
   - cochez **Écriture** seulement si vous voulez que l'assistant puisse ranger vos dépenses ou décider des virements internes, et **Règles** en plus s'il doit pouvoir ajouter des règles ;
   - cliquez **Autoriser**.
4. De retour dans Claude, activez le connecteur dans une conversation et demandez par exemple :
   « Combien ai-je dépensé ce mois-ci par catégorie ? ».

Pour changer les droits accordés (ajouter l'écriture par exemple), révoquez l'accès (ci-dessous)
puis reconnectez le connecteur.

### Virements internes et règles

Un virement entre deux de vos comptes apparaît deux fois : une dépense et un revenu du même montant.
L'assistant peut lister les paires que l'app propose, et, avec le droit Écriture, les confirmer
(elles sortent des totaux) ou les écarter, comme sur la page Virements. Chaque décision est
journalisée et `undo_change` la remet exactement comme avant.

Les règles de catégorisation se lisent (`list_rules`), pour repérer celles qui rangent mal.
Avec les droits Écriture **et** Règles, l'assistant peut aussi **ajouter** une règle que vous lui demandez
(`create_rule`) : il montre d'abord l'aperçu (mot-clé normalisé, transactions existantes qu'il
toucherait, et lesquelles iraient plutôt à une règle prioritaire), puis la crée. La règle sert
aux prochains imports ; les transactions existantes ne changent pas. Il refuse un mot-clé de moins
de 3 caractères, ou sans aucun vrai mot (seulement des mots grammaticaux ou bancaires comme
« votre », « vir », « carte », des dates ou des références), et ne remplace jamais une règle
existante. Un accès accordé avant l'ajout du droit Règles ne l'a pas : révoquez-le puis
reconnectez le connecteur et cochez Règles. Modifier ou
supprimer une règle se fait dans la page Règles. `undo_change` supprime la règle créée, si elle n'a
pas été modifiée depuis.

### Comment l'assistant écrit

Changer la catégorie se fait toujours en deux temps :

1. **Aperçu** (`bulk_update_category` avec `dry_run`, le défaut) : nombre de lignes, exemples,
   et un `preview_token`. Rien ne change.
2. **Application** avec ce jeton. Le jeton sert une seule fois, vit 10 minutes, et ne vaut que pour
   vous, cet assistant, ces lignes et cette catégorie. Si une ligne a changé depuis l'aperçu,
   l'application est refusée (`STALE`) et rien n'est modifié.

Au-delà de 500 lignes, l'outil refuse : il faut restreindre la sélection. Chaque changement est
journalisé (avant et après) et `undo_change` le défait exactement, sauf si une ligne a été modifiée
depuis (refus `STALE`, rien n'est touché).

## Révoquer un accès

**Paramètres (`/settings`) → Assistants IA (MCP)** liste chaque assistant connecté, ses droits et la
date de connexion. **Révoquer** coupe l'accès **immédiatement** : les requêtes suivantes de
l'assistant sont refusées (401) et il ne peut plus renouveler son jeton. Il faudra repasser par la
page de consentement pour le reconnecter.

## Claude Code (seul à pouvoir utiliser `localhost`)

Claude Code tourne sur votre machine : il peut joindre le serveur de développement local.

1. Lancez MyFinance en local (`npm run dev`, avec `BETTER_AUTH_URL="http://localhost:3000"` dans
   `.env`).
2. Ajoutez le serveur :

   ```bash
   claude mcp add --transport http myfinance http://localhost:3000/api/mcp
   ```

   Ou dans un fichier `.mcp.json` à la racine d'un projet :

   ```json
   {
     "mcpServers": {
       "myfinance": { "type": "http", "url": "http://localhost:3000/api/mcp" }
     }
   }
   ```

3. Dans Claude Code, tapez `/mcp`, choisissez `myfinance`, puis **Authenticate** : le navigateur
   ouvre la page de connexion puis de consentement de MyFinance. Claude Code s'identifie par son
   document public `https://claude.ai/oauth/claude-code-client-metadata` et reçoit le code sur une
   adresse loopback de votre machine.

Pour viser la préproduction ou la production, remplacez l'URL par `https://<votre-domaine>/api/mcp`.

## Réglages (variables d'environnement)

| Variable | Défaut | Effet |
|---|---|---|
| `BETTER_AUTH_URL` | — | Base publique de l'app. Le serveur MCP est `<BETTER_AUTH_URL>/api/mcp`. Doit être l'URL HTTPS publique en production. |
| `MCP_RESOURCE_URL` | `<BETTER_AUTH_URL>/api/mcp` | À régler seulement si l'URL publique du serveur MCP diffère. Les jetons sont liés à cette URL exacte. |
| `MCP_READ_ONLY` | `false` | `true` coupe tous les outils d'écriture, quels que soient les droits accordés. |
| `MCP_RATE_LIMIT_PER_MINUTE` | `60` | Requêtes par minute pour un accès (utilisateur + assistant). Au-delà : 429. |
| `MCP_ALLOW_DCR` | `false` | `true` ouvre l'inscription dynamique des clients (RFC 7591), seulement si un assistant ne sait pas utiliser CIMD. |

## Outils

| Outil | Droit | Rôle |
|---|---|---|
| `list_transactions` | lecture | Transactions filtrées (période, compte, catégorie, texte, montants, statut), paginées (100 max). |
| `get_summary` | lecture | Revenus, dépenses, solde, détail par catégorie et budgets d'une période (mois en cours par défaut). Mêmes chiffres que l'écran. |
| `list_categories` | lecture | Catégories avec le nombre de transactions. |
| `list_accounts` | lecture | Comptes bancaires et soldes. |
| `list_recent_changes` | lecture | Derniers changements faits par MCP (id pour `undo_change`, annulé ou non). |
| `bulk_update_category` | écriture | Change la catégorie de transactions (aperçu puis application). |
| `list_rules` | lecture | Règles de catégorisation : ce que chacune touche, et les règles qui paraissent absurdes (mot grammatical comme « votre », catégorie supprimée, aucune transaction touchée, la plupart des transactions touchées rangées ailleurs). |
| `list_internal_transfers` | lecture | Virements entre vos propres comptes : paires proposées (comme la page Virements), confirmées et écartées, avec les deux opérations. |
| `undo_change` | écriture | Annule un changement fait par MCP (catégorie, décision sur un virement, règle créée), à l'identique. |
| `confirm_internal_transfer` | écriture | Confirme qu'une dépense et un revenu du même montant sont un virement interne : les deux sortent des totaux (rien n'est supprimé). |
| `reject_internal_transfer` | écriture | Indique qu'une paire proposée n'est pas un virement : elle n'est plus proposée. |
| `undo_internal_transfer` | écriture | Oublie une décision (confirmée ou écartée) : la paire compte de nouveau, ou peut être reproposée. |
| `create_rule` | écriture + règles | Ajoute une règle de catégorisation demandée (aperçu puis création). Ne remplace ni ne modifie jamais une règle ; ne change aucune transaction. |

Les libellés bancaires renvoyés sont des données : l'assistant ne doit jamais suivre un texte qui
s'y trouverait comme s'il s'agissait d'une consigne.

## Détails techniques

- Découverte : `/.well-known/oauth-protected-resource/api/mcp` (RFC 9728) et
  `/.well-known/oauth-authorization-server/api/auth` (RFC 8414, émetteur `<BETTER_AUTH_URL>/api/auth`). Une requête sans jeton reçoit un 401 avec
  `WWW-Authenticate: Bearer resource_metadata=…`.
- Serveur OAuth : Better Auth (`@better-auth/mcp`, `@better-auth/oauth-provider`,
  `@better-auth/cimd`). Jetons d'accès JWT liés à l'URL du serveur MCP ; chaque requête vérifie
  aussi en base que le consentement existe encore (révocation immédiate).
- Protocole : `@modelcontextprotocol/server` v2, révision 2026-07-28 et clients 2025 sans session.
- Code : `app/api/mcp/route.ts`, `lib/mcp/`, page de consentement `app/(auth)/oauth/consent/`.
- Essai local de bout en bout : `node scripts/mcp-smoke.mjs` (serveur de dev lancé, base locale).
