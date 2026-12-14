import {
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

export const isRequestBodyCapturable = (method: string): boolean => {
  return !['GET', 'HEAD'].includes(String(method || 'GET').toUpperCase());
};

export const shouldCaptureRequestBody = (method: string, captureRequestBody: boolean | (() => boolean)): boolean => {
  if (!captureRequestBody || !isRequestBodyCapturable(method)) {
    return false;
  }

  try {
    return typeof captureRequestBody === 'function' ? !!captureRequestBody() : true;
  } catch (e) {
    return false;
  }
};

const getRequestBodySize = (body: unknown): number | undefined => {
  if (body === undefined || body === null) {
    return 0;
  }

  if (typeof body === 'string') {
    return new Blob([body]).size;
  }

  if (body instanceof URLSearchParams) {
    return new Blob([body.toString()]).size;
  }

  if (body instanceof Blob) {
    return body.size;
  }

  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    return body.byteLength;
  }

  if (body instanceof FormData) {
    // lower bound of the multipart size, so that a large upload is never read only to be dropped
    let size = 0;
    body.forEach((value, name) => {
      size += name.length + (typeof value === 'string' ? value.length : value.size);
    });
    return size;
  }

  return undefined;
};

export const readRequestBody = async (body: unknown, getBlob: () => Promise<Blob>): Promise<NetworkRequestBody> => {
  try {
    if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) {
      return { error: RequestBodyErrorCode.UNREADABLE };
    }

    const knownSize = getRequestBodySize(body);
    if (knownSize > REQUEST_BODY_SIZE_LIMIT) {
      return { size: knownSize, error: RequestBodyErrorCode.TOO_LARGE };
    }

    const blob = await getBlob();
    if (blob.size > REQUEST_BODY_SIZE_LIMIT) {
      return { size: blob.size, error: RequestBodyErrorCode.TOO_LARGE };
    }

    return { text: await blob.text(), size: blob.size };
  } catch (e) {
    return { error: RequestBodyErrorCode.UNREADABLE };
  }
};
