# Performance

These measurements apply to `drizzle-module-grants` 0.1.0. They were taken on 13 December 2026.

## PostgreSQL

The first two comparisons use Node.js 22.17.0, PostgreSQL 17.12 and Drizzle ORM 1.0.0-rc.6 with 32 clients and 32 connections. Higher throughput and lower p95 latency are better.

### Single-player lookup

| Query                          | Role change | Requests/s | p95 (ms) |
| :----------------------------- | :---------: | ---------: | -------: |
| Prepared `run`                 |     Yes     |     24,342 |     2.10 |
| Prepared manual Drizzle batch  |     Yes     |     23,684 |     2.25 |
| `run` with a new query builder |     Yes     |     21,952 |     2.38 |
| Interactive `transaction`      |     Yes     |      9,730 |     4.42 |
| Direct prepared query          |     No      |     31,791 |     1.91 |

The manual batch performs the same role change as `run`. Their throughput ranges overlapped across rounds. The direct query uses the login's permissions and has no explicit transaction.

### Read or update eight players

Both approaches use the same sequence of player IDs. Each request processes eight players. Latency covers the entire request.

| Operation | Query pattern  | Requests/s |  Rows/s | p95 (ms) |
| :-------- | :------------- | ---------: | ------: | -------: |
| `SELECT`  | One statement  |     23,595 | 188,758 |     2.24 |
| `SELECT`  | Batch of eight |     14,064 | 112,510 |     3.88 |
| `UPDATE`  | One statement  |     12,732 | 101,853 |     3.93 |
| `UPDATE`  | Batch of eight |      8,301 |  66,405 |     6.52 |

One statement processed **68% more rows/s for reads** and **53% more for updates**. For reference, updating one player per request reached 15,371 rows/s at 3.24 ms p95.

Both `run` and `batch` used one socket write and one round trip. Including `BEGIN`, role selection and `COMMIT`, PostgreSQL received four statements for `run` and eleven for the eight-query batch.

### Prepared lookup by concurrency

| Runtime         | Clients | Connections | Requests/s | p95 (ms) |
| :-------------- | ------: | ----------: | ---------: | -------: |
| Node.js 22.17.0 |       8 |           8 |     16,322 |     0.74 |
| Node.js 22.17.0 |      16 |          16 |     16,886 |     1.71 |
| Node.js 22.17.0 |      32 |          32 |     24,342 |     2.10 |
| Node.js 22.17.0 |      64 |          64 |     26,102 |     4.17 |
| Bun 1.4.5       |      16 |          16 |     19,456 |     1.46 |

Doubling both counts from 32 to 64 on Node increased throughput by 7% and nearly doubled p95 latency. To isolate the effect of pool size, hold the client count fixed.

## JavaScript

### Time per call without database I/O

| Query path                                    | Node.js (ns) | Bun (ns) |
| :-------------------------------------------- | -----------: | -------: |
| `run` with a prebuilt query                   |           78 |       76 |
| `run` with a callback                         |           95 |       74 |
| Manual batch, cached role statement           |           72 |       66 |
| Manual batch, role statement rebuilt per call |          226 |      200 |

The test replaces the driver call with a stub. Each figure is the median of seven rounds of 50,000 calls after warm-up.

### Retained heap after garbage collection

| Measurement                                        | Node.js (bytes) | Bun (bytes) |
| :------------------------------------------------- | --------------: | ----------: |
| Live registry, 1,000 distinct roles                |       1,184,024 |     895,287 |
| Live registry, 10,000 distinct roles               |      11,846,328 |   9,630,244 |
| Net growth after 1,000,000 calls on one warm scope |          12,416 |       4,315 |

Create the registry once per pool. Each scope retains its methods, a role statement and a lazy query. The pool and input role map already exist when measurement starts.

These are median heap changes across five fresh processes. They exclude peak allocations, socket buffers, server memory and process RSS. Garbage collection and JIT activity can affect small differences.

## TypeScript

TypeScript 5.9.3 checked two consumers with the same 250 distinct projections.

| Consumer          | Type instantiations | Compiler memory (KiB) |
| :---------------- | ------------------: | --------------------: |
| `run`             |              94,679 |               277,756 |
| Manual role batch |             100,257 |               288,131 |

Memory includes the compiler and dependency types. The release check limits instantiations because reported memory varies between runs.

## Package size

| Artifact                             | Measured (bytes) | Release limit (bytes) |
| :----------------------------------- | ---------------: | --------------------: |
| npm archive, compressed              |           13,560 |                16,384 |
| ESM query modules, uncompressed      |            3,453 |                 4,096 |
| CommonJS query modules, uncompressed |            4,042 |                 5,120 |

The archive includes both module formats, declarations, migrations, the README, the license and package metadata. The query module sizes exclude Drizzle. Importing the query entry point does not load migrations or Drizzle Kit.

## Database test conditions

PostgreSQL ran in a local Linux container with six CPUs on an Apple M3 Pro. The table held 65,536 players with a primary key on `id`. Each request read or incremented the score of one player or eight consecutive players. The starting ID varied. Updates returned the affected rows. The test checked the role and IDs on each request and the sum of committed scores at the end.

Each client started its next request after the previous one completed. Each case ran 1,024 warm-up requests and five rounds of 4,096 measured requests in rotating order. Throughput is the median of the five rounds. Latency is the median of the per-round 95th percentiles. It includes pool wait, execution and result decoding. The test used a direct connection and warm data. It excluded HTTP, remote network latency and connection establishment.

## Reproduction

Run these commands separately from the package directory. Docker is required for the database test. The harness creates and removes a disposable database.

```sh
npm ci --ignore-scripts
npm run bench:db
SCOPE_POOL=8 node scripts/throughput.mjs
SCOPE_POOL=32 node scripts/throughput.mjs
SCOPE_POOL=64 node scripts/throughput.mjs
bun scripts/throughput.mjs
npm run bench:runtime
npm run bench:types
npm run test:pack
npm run clean
```

`SCOPE_POOL` sets the connection limit. `SCOPE_CLIENTS` defaults to that limit. Set it separately to measure queueing. `SCOPE_REQUESTS` sets the number of requests per round and `SCOPE_ROUNDS` sets the number of rounds. Use an odd number of rounds. `SCOPE_POSTGRES` selects a server version.
