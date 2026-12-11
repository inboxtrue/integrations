'use strict';

// Creates the private InboxTrue app in a Make zone, or updates it, from the sections in app/, reading each one back.
// Without --live it only lists what it would write.

const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');

const { appDir } = require('./generate');

const read = (file) => fs.readFileSync(path.join(appDir, file), 'utf8');
const manifest = JSON.parse(read('app.json'));

const sameSection = (remote, local) =>
  util.isDeepStrictEqual(typeof remote === 'string' ? JSON.parse(remote) : remote, JSON.parse(local));

const writeSection = async (label, set, get, local) => {
  await set(local);
  if (!sameSection(await get(), local)) {
    throw new Error(`${label} reads back differently from what was uploaded`);
  }
  console.log(`wrote ${label}`);
};

const upload = async (make, { appName, audience, theme }) => {
  const { sdk } = make;
  const existing = (await sdk.apps.list()).find((app) => app.name === appName);
  let version = existing && existing.version;
  if (!existing) {
    const { label, description, language } = manifest.app;
    ({ version } = await sdk.apps.create({ name: appName, label, description, language, theme, audience, private: true }));
    console.log(`created ${appName} version ${version}`);
  }
  if ((await sdk.apps.get(appName, version)).public) {
    throw new Error(`${appName} is public; publish changes through Make's review instead`);
  }
  await writeSection(
    'base',
    (body) => sdk.apps.setSection(appName, version, 'base', body),
    () => sdk.apps.getSection(appName, version, 'base'),
    read('base.json'),
  );

  // Make names connections and webhooks itself, so they are matched by label and modules refer to the returned names.
  const remote = {};
  const connections = await sdk.connections.list(appName);
  for (const connection of manifest.connections) {
    const found =
      connections.find((c) => c.label === connection.label) ||
      (await sdk.connections.create(appName, { type: connection.type, label: connection.label }));
    remote[connection.name] = found.name;
    for (const section of ['api', 'parameters']) {
      await writeSection(
        `connection ${connection.name} ${section}`,
        (body) => sdk.connections.setSection(found.name, section, body),
        () => sdk.connections.getSection(found.name, section),
        read(`connections/${connection.name}/${section}.json`),
      );
    }
  }
  const webhooks = await sdk.webhooks.list(appName);
  for (const webhook of manifest.webhooks) {
    const connection = remote[webhook.connection];
    const found =
      webhooks.find((w) => w.label === webhook.label) ||
      (await sdk.webhooks.create(appName, { type: webhook.type, label: webhook.label, connection }));
    remote[webhook.name] = found.name;
    if ((await sdk.webhooks.get(found.name)).connection !== connection) {
      throw new Error(`link webhook ${found.name} to connection ${connection} in Make's app editor, then run again`);
    }
    for (const section of ['api', 'parameters', 'attach', 'detach']) {
      await writeSection(
        `webhook ${webhook.name} ${section}`,
        (body) => sdk.webhooks.setSection(found.name, section, body),
        () => sdk.webhooks.getSection(found.name, section),
        read(`webhooks/${webhook.name}/${section}.json`),
      );
    }
  }
  const modules = await sdk.modules.list(appName, version);
  for (const mod of manifest.modules) {
    const binding = {
      connection: remote[mod.connection],
      ...(mod.webhook ? { webhook: remote[mod.webhook] } : {}),
    };
    if (modules.some((m) => m.name === mod.name)) {
      await sdk.modules.update(appName, version, mod.name, { label: mod.label, description: mod.description });
    } else {
      await sdk.modules.create(appName, version, {
        name: mod.name,
        typeId: mod.typeId,
        label: mod.label,
        description: mod.description,
        moduleInitMode: 'blank',
        crud: mod.crud || null,
        ...binding,
      });
    }
    const saved = await sdk.modules.get(appName, version, mod.name);
    if (saved.typeId !== mod.typeId || Object.entries(binding).some(([key, value]) => saved[key] !== value)) {
      throw new Error(`module ${mod.name} is saved with a different type, connection or webhook; fix it in Make`);
    }
    for (const section of ['api', 'parameters', 'expect', 'interface', 'samples']) {
      if (fs.existsSync(path.join(appDir, `modules/${mod.name}/${section}.json`))) {
        await writeSection(
          `module ${mod.name} ${section}`,
          (body) => sdk.modules.setSection(appName, version, mod.name, section, body),
          () => sdk.modules.getSection(appName, version, mod.name, section),
          read(`modules/${mod.name}/${section}.json`),
        );
      }
    }
  }
};

const main = async () => {
  const { values } = util.parseArgs({
    options: {
      live: { type: 'boolean', default: false },
      'app-name': { type: 'string', default: manifest.app.name },
      audience: { type: 'string' },
      theme: { type: 'string' },
    },
  });
  if (!values.live) {
    console.log(`would write base, ${manifest.connections.length} connection, ${manifest.webhooks.length} webhook`);
    console.log(`and modules ${manifest.modules.map((m) => m.name).join(', ')} to ${values['app-name']}`);
    console.log('pass --live to upload');
    return;
  }
  const { MAKE_API_KEY: key, MAKE_ZONE: zone } = process.env;
  if (!key || !/^[a-z0-9-]+\.make\.com$/.test(zone || '')) {
    throw new Error('set MAKE_API_KEY and MAKE_ZONE, a bare hostname such as eu1.make.com');
  }
  const { Make } = require('@makehq/sdk');
  // A retried create could leave a second app or component behind, so failures stop the run instead.
  const make = new Make(key, zone, { retry: { maxRetries: 0 } });
  const appName = values['app-name'];
  const known = (await make.sdk.apps.list()).some((app) => app.name === appName);
  if (!known && (!values.audience || !values.theme)) {
    throw new Error('creating the app needs --audience and --theme, as set for the app in Make');
  }
  await upload(make, { appName, audience: values.audience, theme: values.theme });
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
