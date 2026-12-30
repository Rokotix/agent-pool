// Agent Pool: says in the headers of a request to an upstream how long its body really is. Connections to an upstream are
// kept alive and shared by all clients. If the headers name a body that is not sent, the next request of anybody is taken
// for it; if a body is sent that they do not name, it is read as a request of its own.

/** Whether a request goes on with its body. HTTP/2 also lets a client write "get", which Node sends on as GET. */
export const sendsBody = (method = 'GET') => !['GET', 'HEAD'].includes(method.toUpperCase());

/**
 * @template {Record<string, any>} H
 * @param {string|undefined} method
 * @param {H} headers for the upstream, with the client's Content-Length if it gave one
 * @param {number|null} [length] of the body: null when it is piped and the client did not say
 * @returns {H}
 */
export function framed(method = 'GET', headers, length = 0) {
  const name = Object.keys(headers).find(key => key.toLowerCase() === 'content-length');
  if (!sendsBody(method)) {
    if (name === undefined) return headers;
    const { [name]: _, ...rest } = headers;
    return /** @type {H} */ (rest);
  }
  // Node adds these by itself for a POST, but not for a DELETE or OPTIONS.
  if (name !== undefined || length === 0) return headers;
  return length === null ? { ...headers, 'transfer-encoding': 'chunked' } : { ...headers, 'content-length': String(length) };
}

/** The same for a body that is piped from the request of a client. HTTP/2 has no header that announces a body. */
export function framedLike(req, headers) {
  const unnamed = req.headers['transfer-encoding'] || (req.httpVersionMajor === 2 && !req.stream?.endAfterHeaders);
  return framed(req.method, headers, unnamed ? null : 0);
}
