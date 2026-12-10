# InboxTrue for n8n

[n8n](https://n8n.io) community nodes for the [InboxTrue](https://inboxtrue.com)
email validation API.

## Contents

- [Installation](#installation)
- [Credentials](#credentials)
- [Nodes](#nodes)
- [Example workflow](#example-workflow)
- [Development](#development)

## Installation

In n8n, open **Settings → Community Nodes → Install** and enter
`@inboxtrue/n8n-nodes-inboxtrue`. See n8n's
[installation guide](https://docs.n8n.io/integrations/community-nodes/installation/)
for self-hosted instances.

## Credentials

Create an API key on the dashboard's [`/keys`](https://inboxtrue.com/keys) page,
then add an **InboxTrue API** credential in n8n and paste the key. n8n checks it by
reading your credit balance, which costs nothing.

## Nodes

### InboxTrue

| Resource   | Operation   | What it does                                                        |
| ---------- | ----------- | ------------------------------------------------------------------- |
| Email      | Validate    | Checks whether one address can receive mail                         |
| Bulk Order | Create      | Submits up to 200,000 addresses for validation in the background    |
| Bulk Order | Get         | Gets an order's progress                                            |
| Bulk Order | Get Results | Gets a delivered order's results, one item per address              |

**Create** takes addresses separated by new lines or commas, or an expression
returning a list, such as `{{ $json.emails }}` after an Aggregate node.

The node can also be used as a tool by n8n's AI Agent.

### InboxTrue Trigger

Starts the workflow when a bulk order created with the same credential finishes.
The item carries the order, its counts per validity (`validities.valid`,
`validities.invalid`, ...), and `results_url`.

Activating the workflow subscribes its webhook url with InboxTrue, and
deactivating it removes the subscription. Every event is checked against the
subscription's [Standard Webhooks](https://www.standardwebhooks.com) signature
before the workflow runs.

### Billing

- Each checked address costs **one paid credit**.
- Malformed addresses and checks that error out are **free**.
- Once paid credits run out, validations are free under a much lower rate limit.

## Example workflow

Clean a list once a bulk order finishes:

1. **InboxTrue Trigger** starts when the order is delivered.
2. **InboxTrue → Bulk Order → Get Results**, with **Order ID** set to
   `{{ $json.order_id }}` and **Return All** on, outputs one item per address.
3. **Filter** keeps items whose `validity` is `valid`.
4. Send the remaining addresses to your CRM or email tool.

## Development

Requires Node.js 22 or newer. Dependencies are pinned in `package-lock.json` and
installed without lifecycle scripts (see `.npmrc`).

```sh
cd n8n
npm ci
npm run lint
npm test      # builds, then runs the tests; requests are checked against ../openapi.yaml
npm run dev   # starts n8n with these nodes loaded; needs Docker or Podman
```

To release, bump `version` in `package.json`, commit, then push a matching tag,
for example `n8n/v0.1.0`. The `n8n publish` workflow tests the package and
publishes it to npm with provenance.
