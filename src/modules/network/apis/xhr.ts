import { getInterceptRecordForUrl } from '../interceptors';
import { ApiType, NetworkHeaders, NetworkInterceptorArgs, NetworkRequestBody, RequestBodyErrorCode } from '../types';
import {
  captureRequestBody,
  convertSearchParamsToJSON,
  getAbsoluteUrl,
  getCustomResponse,
  getRequestBodyCaptureDecision,
  getRequestBodySize,
  jsonifyIfPossible,
  normalizeMethod,
  REQUEST_BODY_SIZE_LIMIT,
  RequestBodySnapshot,
} from '../utils';

interface XhrBodyCapture {
  result: Promise<NetworkRequestBody | undefined>;
  settled: boolean;
}

interface XMLHttpRequestWithMeta extends XMLHttpRequest {
  startTime: number;
  method: string;
  requestHeaders: NetworkHeaders;
  requestData: unknown;
  url: string;
  requestBodyCapture?: XhrBodyCapture;
}

const noBody = (): { stream: null } => ({ stream: null });

// Native send() copies the body, so a caller may reuse its buffer afterwards: copy what is sent now.
const snapshotXhrBody = (body: unknown): RequestBodySnapshot => {
  const knownSize = getRequestBodySize(body);
  if (body === undefined || body === null || knownSize > REQUEST_BODY_SIZE_LIMIT) {
    return { knownSize, open: noBody };
  }

  const isDocument = typeof Document !== 'undefined' && body instanceof Document;
  let copy: BodyInit;
  if (isDocument) {
    copy = new XMLSerializer().serializeToString(body);
  } else if (typeof body === 'string' || body instanceof Blob) {
    copy = body;
  } else if (body instanceof URLSearchParams) {
    copy = new URLSearchParams(body);
  } else if (body instanceof FormData) {
    const formData = new FormData();
    body.forEach((value, name) => formData.append(name, value));
    copy = formData;
  } else if (body instanceof ArrayBuffer) {
    copy = body.slice(0);
  } else if (ArrayBuffer.isView(body)) {
    copy = new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
  } else {
    copy = String(body);
  }

  return {
    knownSize,
    open: () => {
      const response = new Response(copy);
      return {
        stream: response.body,
        contentType: isDocument ? undefined : response.headers.get('content-type') || undefined,
      };
    },
  };
};

const onReadyStateChange = async function (this: XMLHttpRequestWithMeta): Promise<void> {
  if (this.readyState === 4) {
    const { interceptor, overrideResponse } = getInterceptRecordForUrl(this.url) || {};

    if (!interceptor) {
      return;
    }

    const responseTime = Math.floor(performance.now() - this.startTime);

    const responseHeaders = {};
    this.getAllResponseHeaders()
      .trim()
      .split(/[\r\n]+/)
      .forEach((line: string) => {
        const parts = line.split(': ');
        const header = parts.shift();
        const value = parts.join(': ');
        responseHeaders[header] = value;
      });

    const responseType = this.responseType;
    const bodyCapture = this.requestBodyCapture;
    let requestData: unknown;

    if (this.method === 'POST') {
      requestData = jsonifyIfPossible(this.requestData);
    } else {
      requestData = convertSearchParamsToJSON(this.url);
    }

    // read every field before awaiting: the page may open() this XHR again meanwhile
    const interceptorArgs: NetworkInterceptorArgs = {
      api: ApiType.XHR,
      responseTime,
      method: this.method,
      url: this.url,
      requestHeaders: { ...this.requestHeaders },
      requestData,
      responseType: this.responseType,
      response: this.response,
      responseURL: this.responseURL,
      responseJSON: jsonifyIfPossible(this.response),
      responseHeaders,
      status: this.status,
      statusText: this.statusText,
      contentType: responseHeaders['content-type'],
    };

    if (bodyCapture) {
      // an override must be in place before the page's own readystatechange and load listeners run
      const requestBody =
        overrideResponse && !bodyCapture.settled
          ? { error: RequestBodyErrorCode.UNREADABLE }
          : await bodyCapture.result;
      if (requestBody) {
        interceptorArgs.requestBody = requestBody;
      }
    }

    // if response is not to be overridden, do not wait for interceptor to finish execution
    if (!overrideResponse) {
      const { response } = interceptorArgs;
      if (response instanceof Blob) {
        response.text().then((responseText) => {
          interceptor({
            ...interceptorArgs,
            response: responseText,
            responseJSON: jsonifyIfPossible(responseText),
          });
        });
      } else {
        interceptor(interceptorArgs);
      }
      return;
    }

    const isJsonResponse = responseType === 'json';
    const customResponse = await getCustomResponse(interceptor, interceptorArgs, isJsonResponse);

    if (!customResponse) {
      // nothing to override
      return;
    }

    Object.defineProperty(this, 'response', {
      get() {
        if (isJsonResponse) {
          if (typeof customResponse.body === 'object') {
            return customResponse.body;
          }

          return jsonifyIfPossible(customResponse.body);
        }

        return customResponse.body;
      },
    });

    if (responseType === '' || responseType === 'text') {
      Object.defineProperty(this, 'responseText', { get: () => customResponse.body });
    }

    Object.defineProperty(this, 'status', { get: () => customResponse.status });
    Object.defineProperty(this, 'statusText', { get: () => customResponse.statusText });
    Object.defineProperty(this, 'headers', { get: () => customResponse.headers });
  }
};

const XHR = XMLHttpRequest;
// @ts-ignore
XMLHttpRequest = function () {
  const xhr = new XHR();
  xhr.addEventListener('readystatechange', onReadyStateChange.bind(xhr), false);
  return xhr;
};

XMLHttpRequest.prototype = XHR.prototype;
Object.entries(XHR).map(([key, val]) => {
  XMLHttpRequest[key] = val;
});

const open = XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open = function (method: string, url: string) {
  this.method = normalizeMethod(method);
  this.requestBodyCapture = undefined;
  this.startTime = performance.now();
  this.url = getAbsoluteUrl(url);
  open.apply(this, arguments);
};

const send = XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.send = function (data: unknown) {
  this.requestData = data;
  this.requestBodyCapture = undefined;
  try {
    const { interceptor, captureRequestBody: captureOption } = getInterceptRecordForUrl(this.url) || {};
    const decision = interceptor ? getRequestBodyCaptureDecision(this.method, this.url, captureOption) : false;
    if (decision !== false) {
      const capture: XhrBodyCapture = {
        result: captureRequestBody(decision, snapshotXhrBody(data)),
        settled: false,
      };
      capture.result.then(() => {
        capture.settled = true;
      });
      this.requestBodyCapture = capture;
    }
  } catch (e) {
    // capture must never stop the request
  }
  send.apply(this, arguments);
};

const setRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
XMLHttpRequest.prototype.setRequestHeader = function (header: string, value: string) {
  this.requestHeaders = this.requestHeaders || {};
  this.requestHeaders[header] = value;
  setRequestHeader.apply(this, arguments);
};

['DONE', 'HEADERS_RECEIVED', 'LOADING', 'OPENED', 'UNSENT'].forEach((extraXHRProperty) => {
  XMLHttpRequest[extraXHRProperty] = XHR[extraXHRProperty];
});
