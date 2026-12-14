export enum ApiType {
  XHR = 'xmlhttprequest',
  FETCH = 'fetch',
}

export type NetworkHeaders = Record<string, string>;

export interface NetworkInterceptOptions {
  overrideResponse?: boolean;
  captureRequestBody?: boolean | (() => boolean);
}

export enum RequestBodyErrorCode {
  TOO_LARGE = 'too_large',
  UNREADABLE = 'unreadable',
}

export interface NetworkRequestBody {
  text?: string;
  size?: number;
  error?: RequestBodyErrorCode;
}

export interface NetworkInterceptorArgs {
  api: ApiType;
  method: string;
  url: string;
  requestHeaders: NetworkHeaders;
  requestData: unknown;
  requestBody?: NetworkRequestBody; // only when the interceptor sets captureRequestBody, for methods other than GET and HEAD
  responseHeaders: NetworkHeaders;
  responseType?: string; // only available in XHR
  response: unknown;
  responseURL?: string;
  responseJSON: unknown;
  contentType?: string;
  responseTime?: number;
  status: number;
  statusText: string;
}

export interface CustomResponse {
  body?: unknown;
  headers?: NetworkHeaders;
  status?: number;
  statusText?: string;
}

type NetworkInterceptorReturnValue = CustomResponse | void;

export type NetworkInterceptor = (
  args: NetworkInterceptorArgs,
) => NetworkInterceptorReturnValue | Promise<NetworkInterceptorReturnValue>;
