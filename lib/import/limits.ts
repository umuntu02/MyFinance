// Limits shared by the import wizard (client) and the import action (server).

/** Largest number of operations accepted in one import. */
export const MAX_IMPORT_ROWS = 5000;

/** Largest statement file accepted, in bytes (10 MB). Bank exports are far smaller. */
export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
