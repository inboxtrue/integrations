# InboxTrue for Zapier

A [Zapier Platform CLI](https://github.com/zapier/zapier-platform) app for the
InboxTrue API. The whole app is [`index.js`](index.js).

| Kind    | Name                         | API call                                                                    |
| ------- | ---------------------------- | --------------------------------------------------------------------------- |
| Trigger | Bulk Validation Finished     | Instant: subscribes the Zap through `POST /v1/webhooks`                     |
| Action  | Validate Email               | `GET /v1/email/validate`, with a 25 second timeout                          |
| Action  | Validate List of Emails      | `POST /v1/email/validate/bulk`                                              |
| Search  | Find Bulk Order              | `GET /v1/email/validate/bulk/{order_id}`                                    |
| Search  | Find Bulk Validation Results | The first 500 results from `GET /v1/email/validate/bulk/{order_id}/results` |

Users connect with an API key from the dashboard's
[`/keys`](https://inboxtrue.com/keys) page.

### How the trigger works

Turning a Zap on subscribes its webhook url, and turning it off deletes the
subscription. Every event is checked against the subscription's
[Standard Webhooks](https://www.standardwebhooks.com) signature before it runs
the Zap. A Zapier webhook can't choose its reply, so the app answers the
`webhook.verify` challenge through `POST /v1/webhooks/{webhook_id}/verify`
instead.

## Development

Requires Node.js 18 or newer. Dependencies are pinned in `package-lock.json`
and installed without lifecycle scripts (see `.npmrc`).

```sh
cd zapier
npm ci
npm test              # no network; field names are checked against ../openapi.yaml
npm run validate      # Zapier's schema and publishing checks
```

`INBOXTRUE_API_URL` points a pushed version at another API origin, for example
`npx --no-install zapier-platform env:set 1.0.0 INBOXTRUE_API_URL=https://<host>`.

## Publishing

```sh
npx --no-install zapier-platform login
npx --no-install zapier-platform register "InboxTrue"   # once; writes .zapierapprc
npx --no-install zapier-platform push                    # uploads the version in package.json
```

Then invite testers from the Zapier developer dashboard, and submit the app for
the public directory following Zapier's
[publishing requirements](https://docs.zapier.com/platform/publish/integration-publishing-requirements).
