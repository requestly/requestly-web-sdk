import { getInterceptRecordForUrl } from '../interceptors';
import { ApiType, NetworkInterceptorArgs, NetworkRequestBody } from '../types';
import {
  convertSearchParamsToJSON,
  getAbsoluteUrl,
  getCustomResponse,
  isJsonResponse,
  jsonifyIfPossible,
  parseHeaders,
  readRequestBody,
  shouldCaptureRequestBody,
} from '../utils';

const getInterceptorArgs = async (
  url: string,
  request: Request,
  response: Response,
  responseTime: number,
  requestBodySource?: unknown,
): Promise<NetworkInterceptorArgs> => {
  const method = request.method;
  const requestHeaders = parseHeaders(request.headers);
  let requestData: unknown;
  let requestBody: NetworkRequestBody;

  if (requestBodySource !== undefined) {
    requestBody = await readRequestBody(requestBodySource, () => request.clone().blob());
  }

  if (method === 'POST') {
    requestData = jsonifyIfPossible(await request.text());
  } else {
    requestData = convertSearchParamsToJSON(url);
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

const _fetch = fetch;

// @ts-ignore
fetch = async (resource: RequestInfo, initOptions: RequestInit = {}) => {
  const getOriginalResponse = (): Promise<Response> => _fetch(resource, initOptions);

  let request: Request;
  if (resource instanceof Request) {
    request = resource.clone();
  } else {
    request = new Request(resource.toString(), initOptions);
  }

  const url = getAbsoluteUrl(request.url);
  const startTime = performance.now();
  const originalResponse = await getOriginalResponse();
  const responseTime = Math.floor(performance.now() - startTime);

  const { interceptor, overrideResponse, captureRequestBody } = getInterceptRecordForUrl(url) || {};

  if (!interceptor) {
    return originalResponse;
  }

  const response = originalResponse.clone();
  let requestBodySource: unknown;

  if (shouldCaptureRequestBody(request.method, captureRequestBody)) {
    requestBodySource = initOptions?.body ?? (resource instanceof Request ? resource : null);
  }

  if (!overrideResponse) {
    // do not wait for interceptor to finish execution
    getInterceptorArgs(url, request, response, responseTime, requestBodySource).then(interceptor);
    return originalResponse;
  }

  const interceptorArgs = await getInterceptorArgs(url, request, response, responseTime, requestBodySource);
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
