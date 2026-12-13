import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import process from 'node:process';
import { Inject, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { drizzle } from 'drizzle-orm/postgres';
import { Elysia } from 'elysia';
import express from 'express';
import Fastify from 'fastify';
import { createScopes } from 'drizzle-module-grants';

const { direct, password } = JSON.parse(process.env.SCOPE_TEST);
const db = drizzle({
  connection: {
    url: `postgres://app:${password}@127.0.0.1:${direct}/lab`,
    max: 1,
  },
});
const { reader } = createScopes(db, { reader: 'reader' });
const read = async (scope) => {
  const [row] = await scope.run((q) => q.execute('select owner from records', 'objects'));
  return row.owner;
};

try {
  const elysia = new Elysia().decorate('records', reader).get('/', ({ records }) => read(records));
  const response = await elysia.handle(new Request('http://localhost/'));
  assert.equal(await response.text(), 'reader');

  const app = express();
  app.get('/', async (_req, res) => res.send(await read(reader)));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const result = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(await result.text(), 'reader');
  } finally {
    server.close();
  }

  const fastify = Fastify();
  try {
    fastify.get('/', () => read(reader));
    const result = await fastify.inject({ method: 'GET', url: '/' });
    assert.equal(result.statusCode, 200);
    assert.equal(result.body, 'reader');
  } finally {
    await fastify.close();
  }

  const token = Symbol('records');
  class RecordsModule {
    owner() {
      return read(this.records);
    }
  }
  Inject(token)(RecordsModule.prototype, 'records');
  Module({ providers: [{ provide: token, useValue: reader }] })(RecordsModule);
  const nest = await NestFactory.createApplicationContext(RecordsModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    assert.equal(await nest.get(RecordsModule).owner(), 'reader');
  } finally {
    await nest.close();
  }
  console.log(
    `${process.versions.bun ? 'Bun' : 'Node'}: Elysia, Express, Fastify requests and NestJS provider passed`,
  );
} finally {
  await db.$client.end();
}
