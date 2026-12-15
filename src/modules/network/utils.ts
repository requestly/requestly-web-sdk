import {
  CaptureRequestBodyOption,
  CustomResponse,
  NetworkInterceptor,
  NetworkInterceptorArgs,
  NetworkRequestBody,
  RequestBodyErrorCode,
} from './types';

export const getAbsoluteUrl = (url: string): string => {
  const dummyLink = document.createElement('a');
  dummyLink.href = url;
  return dummyLink.href;
};

export const jsonifyIfPossible = (value: unknown): unknown => {
  if (!value) {
    return value;
  }

  try {
    let jsonString: string;

    if (value instanceof FormData) {
      jsonString = JSON.stringify(Object.fromEntries(value));
    } else if ((value as Buffer).buffer instanceof ArrayBuffer) {
      jsonString = new TextDecoder().decode((value as Buffer).buffer);
    } else if (typeof value !== 'string') {
      jsonString = JSON.stringify(value);
    }

    return JSON.parse(jsonString);
  } catch (e) {
    // no-op
  }

  return value;
};

export const convertSearchParamsToJSON = (url: string): Record<string, unknown> => {
  const result = {};

  if (!url || url === '?' || url.indexOf('?') === -1) {
    return result;
  }

  const paramsObject = Object.fromEntries(new URL(url).searchParams);

  Object.entries(paramsObject).forEach(([paramName, paramValue]) => {
    result[paramName] = jsonifyIfPossible(paramValue);
  });

  return result;
};

export const parseHeaders = (headers: unknown): Record<string, string> => {
  if (headers instanceof Headers) {
    return Array.from(headers).reduce((obj, [key, val]) => {
      obj[key] = val;
      return obj;
    }, {});
  } else if (Array.isArray(headers)) {
    return headers.reduce((obj, [key, val]) => {
      obj[key] = val;
      return obj;
    }, {});
  }

  return headers as Record<string, string>;
};

export const getCustomResponse = async (
  interceptor: NetworkInterceptor,
  args: NetworkInterceptorArgs,
  isJsonResponse: boolean,
): Promise<CustomResponse> => {
  const customResponse = await interceptor(args);

  if (customResponse) {
    if (typeof customResponse === 'object' && isJsonResponse) {
      customResponse.body = JSON.stringify(customResponse);
    }

    if (args.status === 204) {
      customResponse.status = 200;
    }

    return {
      body: args.response,
      headers: args.responseHeaders,
      status: args.status,
      statusText: args.statusText,
      ...customResponse,
    };
  }

  return null;
};

export const isJsonResponse = (response: Response): boolean => {
  return response.headers.get('content-type')?.indexOf('application/json') !== -1;
};

export const REQUEST_BODY_SIZE_LIMIT = 2 * 1024 * 1024;

const STANDARD_METHODS = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT'];

// What the browser sends: XHR and fetch upper-case these methods and keep any other as written.
export const normalizeMethod = (method: string): string => {
  const upper = String(method || 'GET').toUpperCase();
  return STANDARD_METHODS.includes(upper) ? upper : method;
};

export const isRequestBodyCapturable = (method: string): boolean => {
  return !['GET', 'HEAD'].includes(normalizeMethod(method));
};

export type RequestBodyCaptureDecision = boolean | Promise<boolean>;

export const getRequestBodyCaptureDecision = (
  method: string,
  url: string,
  captureRequestBody: CaptureRequestBodyOption,
): RequestBodyCaptureDecision => {
  if (!captureRequestBody || !isRequestBodyCapturable(method)) {
    return false;
  }

  if (typeof captureRequestBody !== 'function') {
    return true;
  }

  try {
    const result = captureRequestBody({ method: normalizeMethod(method), url });
    if (result && typeof (result as Promise<boolean>).then === 'function') {
      return Promise.resolve(result).then(
        (value) => !!value,
        () => false,
      );
    }
    return !!result;
  } catch (e) {
    return false;
  }
};

const utf8Size = (value: string): number => new Blob([value]).size;

export const getRequestBodySize = (body: unknown): number | undefined => {
  if (body === undefined || body === null) {
    return 0;
  }

  if (typeof body === 'string') {
    return utf8Size(body);
  }

  if (body instanceof URLSearchParams) {
    return utf8Size(body.toString());
  }

  if (body instanceof Blob) {
    return body.size;
  }

  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return body.byteLength;
  }

  if (body instanceof FormData) {
    // lower bound: the multipart framing is not counted
    let size = 0;
    body.forEach((value, name) => {
      size += utf8Size(name) + (typeof value === 'string' ? utf8Size(value) : value.size);
    });
    return size;
  }

  return undefined;
};

export const isStreamBody = (body: unknown): boolean =>
  typeof ReadableStream !== 'undefined' && body instanceof ReadableStream;

export interface RequestBodySnapshot {
  knownSize?: number;
  unreadable?: boolean;
  // called only once the capture is decided; must not consume the caller's body
  open: () => { stream: ReadableStream<Uint8Array> | null; contentType?: string };
}

const readBounded = async (stream: ReadableStream<Uint8Array>): Promise<Uint8Array | null> => {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > REQUEST_BODY_SIZE_LIMIT) {
      reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  chunks.forEach((chunk) => {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  });
  return bytes;
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)));
  }
  return btoa(binary);
};

export const requestBodyFromBytes = (bytes: Uint8Array, contentType?: string): NetworkRequestBody => {
  const meta = contentType ? { contentType } : {};
  if (bytes.byteLength > REQUEST_BODY_SIZE_LIMIT) {
    return { size: bytes.byteLength, error: RequestBodyErrorCode.TOO_LARGE, ...meta };
  }

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text, size: bytes.byteLength, ...meta };
  } catch (e) {
    return { text: toBase64(bytes), encoding: 'base64', size: bytes.byteLength, ...meta };
  }
};

export const readRequestBody = async (snapshot: RequestBodySnapshot): Promise<NetworkRequestBody> => {
  try {
    if (snapshot.unreadable) {
      return { error: RequestBodyErrorCode.UNREADABLE };
    }

    if (snapshot.knownSize > REQUEST_BODY_SIZE_LIMIT) {
      return { size: snapshot.knownSize, error: RequestBodyErrorCode.TOO_LARGE };
    }

    const { stream, contentType } = snapshot.open();
    const meta = contentType ? { contentType } : {};
    if (!stream) {
      return { text: '', size: 0, ...meta };
    }

    const bytes = await readBounded(stream);
    if (!bytes) {
      return { error: RequestBodyErrorCode.TOO_LARGE, ...meta };
    }

    return requestBodyFromBytes(bytes, contentType);
  } catch (e) {
    return { error: RequestBodyErrorCode.UNREADABLE };
  }
};

export const captureRequestBody = async (
  decision: RequestBodyCaptureDecision,
  snapshot: RequestBodySnapshot,
): Promise<NetworkRequestBody | undefined> => {
  if (!(await decision)) {
    return undefined;
  }
  return readRequestBody(snapshot);
};
