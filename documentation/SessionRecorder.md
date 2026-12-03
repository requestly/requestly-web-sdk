## SessionRecorder Module

```javascript
// Instantiate Requestly Session Recorder
const sessionRecorder = new Requestly.SessionRecorder({
  console: true, // should record console logs, default=false
  network: true, // should record network API requests, default=false
  maxDuration: 5 * 60 * 1000, // last `maxDuration` milliseconds of session should only be recorded, default=5mins
  relayEventsToTop: false, // if this is an iframe, should relay network events to the top document, default=false
  previousSession: RQSession // the cached session details if any
  ignoreMediaResponse: true // should drop the payload of media request, default=true
  maxPayloadSize: 100 * 1024 // requests/response payload larger than this many UTF-8 bytes would be dropped, default=100KB
});

// Start sessionRecorder
sessionRecorder.start();

// Stop sessionRecorder
sessionRecorder.stop();

// Get session data from sessionRecorder
const data = sessionRecorder.getSession();
```

### Iframes

- **Same-origin iframes:** the top document's recorder records their DOM. A recorder created in the iframe with `relayEventsToTop: true` sends the iframe's network events to the top document, addressed to the top document's origin only.
- **Cross-origin iframes are not recorded.** A recorder with `relayEventsToTop: true` in a frame whose origin differs from the top document's records nothing, so no session data crosses origins.
- The top document records a relayed event only when it comes from a frame inside it that has the top document's origin.
