/**
 * Cue's settings are named CUE_*, such as CUE_INSTANCE and CUE_LIVE_PORT. The code reads them under their older
 * AMC_* names (from Amp Malleable Client, Cue's name before 2026-12-08), which still work; a CUE_ name wins.
 * Imported first by each entry point, so every module sees the AMC_ name.
 */
for (const [k, v] of Object.entries(process.env)) if (k.startsWith('CUE_') && v !== undefined) process.env[`AMC_${k.slice(4)}`] = v;
