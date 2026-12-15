import { getInterceptRecordForUrl } from '../interceptors';
import { ApiType, NetworkInterceptorArgs, NetworkRequestBody } from '../types';
import {
  captureRequestBody,
  convertSearchParamsToJSON,
  getAbsoluteUrl,
  getCustomResponse,
  getRequestBodyCaptureDecision,
  getRequestBodySize,
  isJsonResponse,
  isStreamBody,
  jsonifyIfPossible,
  parseHeaders,
  RequestBodyCaptureDecision,
  requestBodyFromBytes,
} from '../utils';

interface FetchBodyCapture {
  decision: RequestBodyCaptureDecision;
  knownSize?: number;
  streamBody: boolean;
}

const getInterceptorArgs = async (
  url: string,
  request: Request,
  response: Response,
  responseTime: number,
  capture: FetchBodyCapture,
): Promise<NetworkInterceptorArgs> => {
  const method = request.method;
  const requestHeaders = parseHeaders(request.headers);
  const contentType = request.headers.get('content-type') || undefined;
  let requestData: unknown;
  let requestBody: NetworkRequestBody;

  if (capture.streamBody) {
    requestData = method === 'POST' ? undefined : convertSearchParamsToJSON(url);
    requestBody = await captureRequestBody(capture.decision, { unreadable: true, open: () => ({ stream: null }) });
  } else if (method === 'POST') {
    if (await capture.decision) {
      // one read serves both requestData and requestBody
      const bytes = new Uint8Array(await request.arrayBuffer());
      requestData = jsonifyIfPossible(new TextDecoder().decode(bytes));
      requestBody = requestBodyFromBytes(bytes, contentType);
    } else {
      requestData = jsonifyIfPossible(await request.text());
    }
  } else {
    requestData = convertSearchParamsToJSON(url);
    requestBody = await captureRequestBody(capture.decision, {
      knownSize: capture.knownSize,
      open: () => ({ stream: request.body, contentType }),
    });
  }

  const responseData = await response.text();
  const responseHeaders = parseHeaders(response.headers);
  const responseDataAsJson = jsonifyIfPossible(responseData);

  return {
    api: ApiType.FETCH,
    method,
    url,
    requestHeaders,
    requestData,
    ...(requestBody && { requestBody }),
    response: responseData,
    responseURL: response.url,
    responseJSON: responseDataAsJson,
    responseHeaders,
    contentType: responseHeaders['content-type'],
    responseTime,
    status: response.status,
    statusText: response.statusText,
  };
};

// The request fetch sends: init's method, headers and body replace those of a Request input.
// A stream body is left out so the caller's stream is never touched; its method and headers still apply.
const getRequest = (resource: RequestInfo, initOptions: RequestInit): Request => {
  const isRequest = resource instanceof Request;
  if (isStreamBody(initOptions.body)) {
    const init: RequestInit = { ...initOptions };
    delete init.body;
    return new Request(isRequest ? resource.url : resource.toString(), {
      ...init,
      method: init.method || (isRequest ? resource.method : undefined),
      headers: init.headers || (isRequest ? resource.headers : undefined),
    });
  }

  if (!isRequest) {
    return new Request(resource.toString(), initOptions);
  }

  const request = resource.clone();
  if (Object.keys(initOptions).length === 0) {
    return request;
  }

  try {
    return new Request(request, initOptions);
  } catch (e) {
    return resource.clone();
  }
};

const getBodyCapture = (
  resource: RequestInfo,
  initOptions: RequestInit,
  request: Request,
  url: string,
): FetchBodyCapture => {
  const { interceptor, captureRequestBody } = getInterceptRecordForUrl(url) || {};
  const decision = interceptor ? getRequestBodyCaptureDecision(request.method, url, captureRequestBody) : false;
  const streamBody = isStreamBody(initOptions.body);
  if (decision === false || streamBody) {
    return { decision, streamBody };
  }

  const hasInitBody = initOptions.body !== undefined && initOptions.body !== null;
  if (hasInitBody) {
    return { decision, streamBody, knownSize: getRequestBodySize(initOptions.body) };
  }

  return { decision, streamBody, knownSize: resource instanceof Request ? undefined : 0 };
};

const _fetch = fetch;

// @ts-ignore
fetch = async (resource: RequestInfo, initOptions: RequestInit = {}) => {
  const getOriginalResponse = (): Promise<Response> => _fetch(resource, initOptions);

  const request = getRequest(resource, initOptions || {});
  const url = getAbsoluteUrl(request.url);
  const bodyCapture = getBodyCapture(resource, initOptions || {}, request, url);

  const startTime = performance.now();
  const originalResponse = await getOriginalResponse();
  const responseTime = Math.floor(performance.now() - startTime);

  const { interceptor, overrideResponse } = getInterceptRecordForUrl(url) || {};

  if (!interceptor) {
    return originalResponse;
  }

  const response = originalResponse.clone();

  if (!overrideResponse) {
    // do not wait for interceptor to finish execution
    getInterceptorArgs(url, request, response, responseTime, bodyCapture).then(interceptor);
    return originalResponse;
  }

  const interceptorArgs = await getInterceptorArgs(url, request, response, responseTime, bodyCapture);
  const customResponse = await getCustomResponse(interceptor, interceptorArgs, isJsonResponse(response));

  if (!customResponse) {
    // nothing to override, return original response
    return originalResponse;
  }

  return new Response(new Blob([customResponse.body as BlobPart]), {
    status: customResponse.status,
    statusText: customResponse.statusText,
    headers: customResponse.headers,
  });
};
