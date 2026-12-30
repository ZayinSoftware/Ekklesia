export const DEFAULT_FOLDER = "backups";

/**
 * What a person typed as storage: a name or an address, or a whole place as their computer shows it,
 * `\\church-nas\backups` or `smb://church-nas/backups`, which has the folder in it.
 */
export function readStorage(typed: string): { readonly server: string; readonly folder?: string } {
  const [server = "", ...folders] = typed
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:smb:|cifs:)?\/*/iu, "")
    .split("/");
  const folder = readFolder(folders.join("/"));
  return { server: server.toLowerCase(), ...(folder === "" ? {} : { folder }) };
}

export const readFolder = (typed: string): string =>
  typed
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/gu, "");
