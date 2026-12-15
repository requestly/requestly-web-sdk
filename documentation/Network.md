## Network Module

### Intercept API request and override response

```javascript
Requestly.Network.intercept(urlPattern, callback, overrideResponse);
// or
Requestly.Network.intercept(urlPattern, callback, { overrideResponse, captureRequestBody });
```

Invokes `callback` whenever a request URL matches `urlPattern` regex. 
If `overrideResponse` is passed as `true`, the return value from `callback` will be used to override the response.
If `captureRequestBody` is passed as `true`, `callback` also receives the request body as `requestBody` for every method except GET and HEAD. It can also be a function `({ method, url }) => boolean`, or one that returns a `Promise<boolean>`. It is called for each such request when the request is sent, before the body is read. When it returns `false`, the body is not read and `requestBody` is absent. A promise defers the read until it settles: the body sent is copied at send time and read only if the promise resolves to `true`. With `overrideResponse`, an XHR override is never held back for the body: a body still being read when the response arrives is given as `error: "unreadable"`. The option is off by default, and `requestData` is the same either way.

Example usage:
```javascript
Requestly.Network.intercept(/^https:\/\/example\.com.*/, (args) => {
  const { method, url, response } = args;
  // your logic 
  return { body: responseToOverride }; // or return null if you don't want to override response in some case
}, true);
```

#### Specifications:

`urlPattern` - A RegExp pattern to match with the request URL.

The corresponding callback passed to `intercept` method will be invoked with an object `args`.

> **Note:**
> If there are multiple URL patterns satisfying a request URL, only the lastest interceptor callback will be invoked.

All properties in `args` object received in `intercept` method callback:

| Argument | Description |
| -------- | ----------- |
| api | API used to make AJAX request - "xmlhttprequest" or "fetch" |
| method | Request method like "GET", "POST", "PUT", etc. |
| url | Request URL |
| requestHeaders | A JSON object denoting key-value pairs where key is request header name and value is header value |
| requestData | Request payload. In case of GET request, it will be a JSON object denoting query parameters in URL |
| requestBody | Only with `captureRequestBody`, for methods other than GET and HEAD. An object `{ text, encoding, size, contentType, error }` describing the body as it was sent. `text` is the body decoded as UTF-8; a body that is not valid UTF-8 is given as base64 with `encoding: "base64"`. `size` is its size in bytes. `contentType` is the type the browser sends for the body when the page sets none (for example `multipart/form-data; boundary=…` for `FormData`, matching the boundary in `text`). Bodies over 2 MB are not read: `text` is absent, `error` is `"too_large"`, and `size` is set when it is known without reading. A body that cannot be read without consuming it (a `ReadableStream`), or fails to read, has only `error: "unreadable"`; with a stream body, `method` is still the one sent. |
| responseHeaders | A JSON object denoting key-value pairs where key is response header name and value is header value |
| responseType | Type of data contained in response. This is available only in case of [XMLHttpRequest](https://developer.mozilla.org/en-US/docs/Web/API/XMLHttpRequest/responseType). |
| contentType | Response header [Content-Type](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Content-Type) |
| response | Original response body |
| responseJSON | JSON object parsed from response, if response is of JSON type.  |
| responseTime | Response time in milliseconds |
| status | HTTP response status code |
| statusText | HTTP response status text |

Attributes of response which can be returned from `intercept` method callback to override response:

| Attribute | Description |
| --------- | ----------- |
| body | Custom response body. No need to stringify if response type is JSON. |
| headers | Custom response headers |
| status | Custom HTTP response status code |
| statusText | Custom HTTP response status text |

### Clear all API interceptors

```javascript
Requestly.Network.clearInterceptors();
```
Stops watching API requests by clearing all registered URL interceptors.