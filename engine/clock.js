// The world's clock: the world plays at a fixed pace from its launch, so every moment in real
// time has exactly one epoch, the same for every viewer. Shared by Node and browsers.
//   world: { launch: ISO time, rate: epochs per second, chunk: epochs per stream chunk, ... }

export const epochAt = (world, ms = Date.now()) =>
  world.launch ? Math.max(0, Math.floor(((ms - Date.parse(world.launch)) / 1000) * world.rate)) : 0;

export const timeOf = (world, epoch) => Date.parse(world.launch) + (epoch / world.rate) * 1000;

export const chunkOf = (world, epoch) => Math.floor(epoch / world.chunk) * world.chunk;

// The universe (branch) an epoch belongs to: the last one that started at or before it.
export const universeAt = (world, epoch) =>
  world.universes.filter((u) => u.from <= epoch).sort((a, b) => b.from - a.from)[0];
