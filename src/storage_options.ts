// The database choice offered by every Blasto Inc service, recommended option first.
export const databaseOptions = [
  { id: "hyperdrive", recommended: true, binding: "HYPERDRIVE", setting: "STORAGE_BACKEND=hyperdrive" },
  { id: "d1", recommended: false, binding: "DB", setting: "STORAGE_BACKEND=d1" },
];
export const databaseSetup = (backend = "cloudflare") => ({ backend, options: databaseOptions });
