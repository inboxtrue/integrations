# InboxTrue Integrations

[![Spec](https://github.com/inboxtrue/integrations/actions/workflows/spec.yml/badge.svg)](https://github.com/inboxtrue/integrations/actions/workflows/spec.yml)
[![License: MIT](https://img.shields.io/github/license/inboxtrue/integrations)](https://github.com/inboxtrue/integrations/blob/master/LICENSE)

Connect the [InboxTrue](https://inboxtrue.com) email validation API to
automation and no-code platforms.

Every app in this repository is built from the API's published OpenAPI spec, so
each one offers the same operations, fields, and webhook events as the API
itself.

## Contents

- [Platforms](#platforms)
- [The OpenAPI spec](#the-openapi-spec)
- [Calling the API directly](#calling-the-api-directly)
- [Development](#development)
- [License](#license)

## Platforms

| Platform | Source              | Status         |
| -------- | ------------------- | -------------- |
| Make     | [`make/`](make)     | In development |
| n8n      | [`n8n/`](n8n)       | In development |
| Zapier   | [`zapier/`](zapier) | In development |

Until your platform has an app, any tool with an HTTP request step can call the
API directly, as shown [below](#calling-the-api-directly).

From a terminal, use the [InboxTrue CLI](https://github.com/inboxtrue/inboxtrue).

## The OpenAPI spec

[`openapi.yaml`](openapi.yaml) is a copy of the spec the API publishes at
[`https://api.inboxtrue.com/swagger.yaml`](https://api.inboxtrue.com/swagger.yaml).
You can browse it at [`api.inboxtrue.com/swagger`](https://api.inboxtrue.com/swagger).

Apps in this repository are generated from that copy or checked against it. CI
downloads the published spec on every push and pull request and once a day, and
fails when it differs from the copy committed here.

## Calling the API directly

Create an API key on the dashboard's [`/keys`](https://inboxtrue.com/keys) page
and send it as a Bearer token:

```sh
curl -H "Authorization: Bearer $INBOXTRUE_API_KEY" \
  "https://api.inboxtrue.com/v1/email/validate?email=alice@example.com"
```

| Task                            | Operation                                        |
| ------------------------------- | ------------------------------------------------ |
| Validate one address            | `GET /v1/email/validate`                         |
| Validate a list in bulk         | `POST /v1/email/validate/bulk`                   |
| Check a bulk order              | `GET /v1/email/validate/bulk/{order_id}`         |
| Read a bulk order's results     | `GET /v1/email/validate/bulk/{order_id}/results` |
| Get notified when orders finish | `POST /v1/webhooks`                              |
| Check your credit balance       | `GET /v1/credits`                                |

Bulk orders are processed in the background. Poll the order until its `status`
is `delivered`, or subscribe a webhook to be notified when it is, either through
`POST /v1/webhooks` or on the dashboard. Webhooks are signed following the
[Standard Webhooks](https://www.standardwebhooks.com) scheme. Once an order is
delivered, page through its results as JSON by following `next_url` until
`has_more` is `false`. The [API docs](https://inboxtrue.com/docs) cover every
parameter, response, and event.

### Billing

- Each checked address costs **one paid credit**.
- Malformed addresses and checks that error out are **free**.
- Once paid credits run out, validations are free under a much lower rate limit.

## Development

To update the spec after the API changes:

```sh
curl -fsSL -o openapi.yaml https://api.inboxtrue.com/swagger.yaml
git diff openapi.yaml
```

Then update any app the change affects, and commit both together. Each app's
README explains how to build and test it.

## License

[MIT](LICENSE)
