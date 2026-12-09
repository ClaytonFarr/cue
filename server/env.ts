/**
 * Cue's settings are named CUE_*, such as CUE_INSTANCE and CUE_LIVE_PORT. Their older AMC_* names (from Cue's name
 * before 2026-12-08) still work for installs whose job files, Mac app or launcher were written then: an AMC_ name
 * counts only when its CUE_ name is unset. Imported first by each entry point, so every module sees the CUE_ name.
 */
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('AMC_') && v !== undefined && process.env[`CUE_${k.slice(4)}`] === undefined) process.env[`CUE_${k.slice(4)}`] = v;
