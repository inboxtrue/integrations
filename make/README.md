# InboxTrue for Make

A [Make](https://www.make.com) custom app for the InboxTrue API, generated from
the repository's [`openapi.yaml`](../openapi.yaml).

| Kind            | Name                               | API call                                                      |
| --------------- | ---------------------------------- | ------------------------------------------------------------- |
| Instant trigger | Watch Delivered Bulk Orders        | Subscribes through `POST /v1/webhooks`, then reads the order  |
| Action          | Validate an Email Address          | `GET /v1/email/validate`, with a 30 second default timeout    |
| Action          | Validate a List of Email Addresses | `POST /v1/email/validate/bulk`                                |
| Action          | Get a Bulk Order                   | `GET /v1/email/validate/bulk/{order_id}`                      |
| Action          | Get Credit Balance                 | `GET /v1/credits`                                             |
| Search          | List Bulk Orders                   | `GET /v1/email/validate/bulk`, page by page                   |
| Search          | List Bulk Order Results            | `GET /v1/email/validate/bulk/{order_id}/results`, by cursor   |
| Universal       | Make an API Call                   | Any path, with the connection's API key                       |

Users connect with an API key from the dashboard's
[`/keys`](https://inboxtrue.com/keys) page.

## How it is built

[`generate.js`](generate.js) writes every component section into [`app/`](app)
from two inputs:

- [`openapi.yaml`](../openapi.yaml) gives each module its URL, method, input
  fields, output interface and samples.
- [`definition.js`](definition.js) says which operation each module calls, how
  searches page, and holds the connection, Base and webhook.

Every operation in the spec must either have a module or be listed in
`excludedOperations`, so a new endpoint fails the tests until it is placed.

### How the trigger works

Activating a scenario subscribes its webhook url, and deactivating it deletes
the subscription. The webhook answers the `webhook.verify` challenge itself
and runs the scenario only for `email.bulk.validated` events. Make can't check
a [Standard Webhooks](https://www.standardwebhooks.com) signature, so the
trigger reads the order back from the API with the connection's key and
outputs that rather than the event body.

## Development

Requires Node.js 20 or newer. Dependencies are pinned in `package-lock.json`
and installed without lifecycle scripts (see `.npmrc`).

```sh
cd make
npm ci
npm run generate    # rewrite app/ after changing openapi.yaml or definition.js
npm test            # no network; app/ must match what generate.js builds
```

## Uploading

[`upload.js`](upload.js) uses Make's [`@makehq/sdk`](https://www.npmjs.com/package/@makehq/sdk)
to create the app as a private app, or update it, and reads every section
back. Without `--live` it only prints what it would write. The API key needs
the `sdk-apps:read` and `sdk-apps:write` scopes.

```sh
MAKE_API_KEY=... MAKE_ZONE=eu1.make.com npm run upload -- --live --audience <audience> --theme <#rrggbb>
```

`--audience` and `--theme` are needed only when the app doesn't exist yet. The
script never publishes the app or asks Make for a review.
