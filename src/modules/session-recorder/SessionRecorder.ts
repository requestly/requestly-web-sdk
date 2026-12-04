import { record, getRecordConsolePlugin, EventType, recordOptions } from 'rrweb';
import {
  Environment,
  NetworkEventData,
  RQNetworkEventErrorCodes,
  RQSession,
  RQSessionEvent,
  RQSessionEvents,
  RQSessionEventType,
  RRWebEventData,
} from './types';
import Bowser from 'bowser';
import { Network } from '../network';
import { getObjectSizeInBytes, isMediaRequest } from './utils';
import { Storage, StorageType, StorageEventData } from '../storage';

const POST_MESSAGE_SOURCE = 'requestly:websdk:sessionRecorder';
const RELAY_EVENT_MESSAGE_ACTION = 'relayEventToTopDocument';
const DEFAULT_MAX_DURATION = 5 * 60 * 1000;
const MAX_FRAME_DEPTH = 50;

interface RelayEventMessagePayload {
  eventType: RQSessionEventType;
  event: RQSessionEvent;
  url: string;
}

export interface SessionRecorderOptions {
  maxDuration?: number;
  console?: boolean;
  network?: boolean;
  relayEventsToTop?: boolean;
  previousSession?: RQSession;
  ignoreMediaResponse?: boolean;
  maxPayloadSize?: number; // in Bytes
  localStorage?: boolean;
  sessionStorage?: boolean;
  captureHeaders?: boolean;
}

export class SessionRecorder {
  #options: SessionRecorderOptions;
  #stopRecording: () => void;
  #url: string;
  #environment: Environment;
  #lastTwoSessionEvents: [RQSessionEvents, RQSessionEvents];

  constructor(options: SessionRecorderOptions) {
    this.#options = {
      ...options,
      maxDuration: options.maxDuration ?? DEFAULT_MAX_DURATION,
      relayEventsToTop: options.relayEventsToTop && window.top !== window,
      ignoreMediaResponse: options.ignoreMediaResponse ?? true,
      maxPayloadSize: options.maxPayloadSize ?? 100 * 1024, // 100KB max payload size of any request/response
    };
    this.#url = window.location.href;

    if (!this.#options.relayEventsToTop) {
      this.#captureEnvironment();

      window.addEventListener('message', (message) => {
        const payload = this.#getTrustedRelayPayload(message);
        if (!payload) {
          return;
        }

        const { eventType, event, url } = payload;
        this.#addEvent(eventType, {
          ...event,
          frameUrl: url,
        });
      });
    }
  }

  start(): void {
    const plugins = [];
    if (this.#options.console) {
      plugins.push(getRecordConsolePlugin());
    }

    const commonRrwebOptions: Partial<recordOptions<unknown>> = {
      recordAfter: 'DOMContentLoaded',
      // With this on, rrweb in a cross-origin frame posts every event it records to window.parent with
      // target origin '*', and rrweb in the top page accepts events from any embedded frame.
      // Cross-origin frames are not recorded, so it stays off. Same-origin frames are recorded by the
      // top page's rrweb directly and need no messages.
      recordCrossOriginIframes: false,
      blockClass: 'rq-element',
    };

    if (this.#options.relayEventsToTop) {
      // Only a frame with the top page's origin relays its network events, and only to that origin.
      // A frame of any other origin records nothing, so nothing it sees reaches a page of another origin.
      const topOrigin = this.#getTopOriginIfSameOrigin();
      if (topOrigin) {
        this.#interceptNetworkRequests((event) => {
          this.#relayEventToTopDocument(RQSessionEventType.NETWORK, event, topOrigin);
        });
      }

      return;
    }

    const lastSessionEvents = this.#options.previousSession?.events ?? this.#getEmptySessionEvents();
    this.#lastTwoSessionEvents = [this.#getEmptySessionEvents(), lastSessionEvents];
    this.#stopRecording = record({
      plugins,
      ...commonRrwebOptions,
      checkoutEveryNms: this.#options.maxDuration,
      emit: (event, isCheckout) => {
        if (isCheckout) {
          const previousSessionEvents = this.#lastTwoSessionEvents[1];
          const previousSessionRRWebEvents = previousSessionEvents[exports.RQSessionEventType.RRWEB];
          if (previousSessionRRWebEvents.length > 1) {
            const timeElapsedInBucket =
              previousSessionRRWebEvents[previousSessionRRWebEvents.length - 1].timestamp -
              previousSessionRRWebEvents[0].timestamp;
            // final session duration should be between T and 2T where T is maxDuration
            if (timeElapsedInBucket >= this.#options.maxDuration) {
              this.#lastTwoSessionEvents = [previousSessionEvents, this.#getEmptySessionEvents()];
            }
          }
        }

        this.#addEvent(RQSessionEventType.RRWEB, event);
      },
    });

    this.#interceptNetworkRequests((event) => {
      this.#addEvent(RQSessionEventType.NETWORK, event);
    });

    if (this.#options.localStorage) {
      Storage.startCapturingStorage(StorageType.LOCAL, this.#addStorageEvent);
    }
    if (this.#options.sessionStorage) {
      Storage.startCapturingStorage(StorageType.SESSION, this.#addStorageEvent);
    }
  }

  stop(): void {
    this.#stopRecording?.();
    this.#stopRecording = null;
    Network.clearInterceptors();
    Storage.stopCapturingStorage();
  }

  getSession(): RQSession {
    if (this.#options.relayEventsToTop) {
      return null;
    }

    const events: RQSessionEvents = {};
    Object.values(RQSessionEventType).forEach((eventType) => {
      if (eventType === RQSessionEventType.STORAGE) {
        events[RQSessionEventType.STORAGE] = {
          [StorageType.LOCAL]: this.#lastTwoSessionEvents[0][RQSessionEventType.STORAGE][StorageType.LOCAL].concat(
            this.#lastTwoSessionEvents[1][RQSessionEventType.STORAGE][StorageType.LOCAL],
          ),
        };
        events[RQSessionEventType.STORAGE][StorageType.SESSION] = this.#lastTwoSessionEvents[0][
          RQSessionEventType.STORAGE
        ][StorageType.SESSION].concat(this.#lastTwoSessionEvents[1][RQSessionEventType.STORAGE][StorageType.SESSION]);
      } else {
        events[eventType] = this.#lastTwoSessionEvents[0][eventType].concat(this.#lastTwoSessionEvents[1][eventType]);
      }
    });

    const rrwebEvents = events[RQSessionEventType.RRWEB] as RRWebEventData[];
    const firstEventTime = rrwebEvents[0]?.timestamp;
    const lastEventTime = rrwebEvents[rrwebEvents.length - 1]?.timestamp;

    return {
      attributes: {
        url: this.#options.previousSession?.attributes.url ?? this.#url,
        startTime: firstEventTime,
        duration: lastEventTime - firstEventTime,
        environment: this.#options.previousSession?.attributes.environment ?? this.#environment,
      },
      events,
    };
  }

  #interceptNetworkRequests(captureEventFn: (event: NetworkEventData) => void): void {
    if (!this.#options.network) {
      return;
    }

    Network.intercept(
      /.*/,
      ({
        method,
        url,
        requestData,
        responseJSON,
        responseURL,
        contentType,
        status,
        statusText,
        responseTime,
        requestHeaders,
        responseHeaders,
      }) => {
        const eventData: NetworkEventData = {
          timestamp: Date.now(),
          method,
          url,
          requestData,
          response: responseJSON,
          responseURL,
          contentType,
          status,
          statusText,
          responseTime,
        };
        if (this.#options.captureHeaders) {
          eventData.requestHeaders = requestHeaders;
          eventData.responseHeaders = responseHeaders;
        }

        captureEventFn(this.#filterOutLargeNetworkValues(eventData));
      },
    );
  }

  #addEvent(eventType: RQSessionEventType, event: RQSessionEvent): void {
    if (eventType === RQSessionEventType.STORAGE) {
      this.#addStorageEvent(event as StorageEventData);
      return;
    }

    const previousSessionEvents = this.#lastTwoSessionEvents[1]?.[eventType];
    // DOMContentLoaded events sometimes come out of order
    if (event.type === EventType.DomContentLoaded) {
      const insertIndex = previousSessionEvents?.findIndex((arrayEvent) => event.timestamp < arrayEvent.timestamp);
      if (insertIndex > -1) {
        previousSessionEvents?.splice(insertIndex, 0, event);
        return;
      }
    }
    previousSessionEvents?.push(event);
  }

  #addStorageEvent = (event: StorageEventData): void => {
    const previousStorageEvents = this.#lastTwoSessionEvents[1][RQSessionEventType.STORAGE];
    previousStorageEvents[event.storageType].push(event);
  };

  /**
   * The top page's origin, when this frame has the same origin as the top page. Otherwise null:
   * reading another origin's `origin` throws, and an opaque origin ('null') cannot be a postMessage target.
   * Uses the documents' own origins (`window.origin`), not their URLs' (`location.origin`): an about:blank
   * or srcdoc iframe inherits its parent's origin while its URL's origin is 'null'.
   */
  #getTopOriginIfSameOrigin(): string | null {
    try {
      const ownOrigin = window.origin;
      const topOrigin = window.top.origin;
      if (ownOrigin && ownOrigin !== 'null' && topOrigin === ownOrigin) {
        return topOrigin;
      }
    } catch (e) {
      // the top page has another origin
    }

    return null;
  }

  /**
   * True when the message was sent by a frame nested anywhere inside this window, at any depth.
   * `parent` is readable on windows of any origin, so the walk works through cross-origin frames.
   */
  #isDescendantFrame(source: MessageEventSource | null): boolean {
    if (!source || source === window) {
      return false;
    }

    let frame = source as Window;
    for (let depth = 0; depth < MAX_FRAME_DEPTH; depth++) {
      let parent: Window;
      try {
        parent = frame.parent;
      } catch (e) {
        return false;
      }

      if (!parent || parent === frame) {
        // reached a top-level window that is not this one
        return false;
      }

      if (parent === window) {
        return true;
      }

      frame = parent;
    }

    return false;
  }

  /**
   * The relayed network event in a message, when the message is one this page should record:
   * sent by a frame inside this page, from this page's origin, carrying a network event.
   * Everything else returns null and is dropped: other origins, other windows, other event types,
   * malformed payloads.
   */
  #getTrustedRelayPayload(message: MessageEvent): RelayEventMessagePayload | null {
    // the document's origin, which is what message.origin reports for the sender too
    const ownOrigin = window.origin;
    if (!ownOrigin || ownOrigin === 'null' || message.origin !== ownOrigin) {
      return null;
    }

    if (!this.#isDescendantFrame(message.source)) {
      return null;
    }

    const data = message.data;
    if (
      !data ||
      typeof data !== 'object' ||
      data.source !== POST_MESSAGE_SOURCE ||
      data.action !== RELAY_EVENT_MESSAGE_ACTION
    ) {
      return null;
    }

    const payload = data.payload;
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.eventType !== RQSessionEventType.NETWORK ||
      !payload.event ||
      typeof payload.event !== 'object' ||
      typeof payload.url !== 'string'
    ) {
      return null;
    }

    return payload as RelayEventMessagePayload;
  }

  #captureEnvironment(): void {
    const userAgent = window.navigator.userAgent;
    const parsedEnvironment = Bowser.parse(userAgent);
    this.#environment = {
      userAgent,
      language: window.navigator.languages?.[0] || window.navigator.language,
      browser: parsedEnvironment.browser,
      os: parsedEnvironment.os,
      // @ts-ignore
      platform: parsedEnvironment.platform,
      browserDimensions: {
        width: window.innerWidth,
        height: window.innerHeight,
      },
      screenDimensions: {
        width: window.screen.width,
        height: window.screen.height,
      },
      devicePixelRatio: window.devicePixelRatio,
    };
  }

  #getEmptySessionEvents(): RQSessionEvents {
    const emptySessionEvents: RQSessionEvents = {};

    Object.values(RQSessionEventType).forEach((eventType) => {
      if (eventType === RQSessionEventType.STORAGE) {
        Object.values(StorageType).forEach((storageType) => {
          emptySessionEvents[RQSessionEventType.STORAGE] = {
            ...emptySessionEvents[RQSessionEventType.STORAGE],
            [storageType]: [],
          };
        });
      } else {
        emptySessionEvents[eventType] = [];
      }
    });
    return emptySessionEvents;
  }

  #relayEventToTopDocument(eventType: RQSessionEventType, event: RQSessionEvent, topOrigin: string): void {
    window.top.postMessage(
      {
        source: POST_MESSAGE_SOURCE,
        action: RELAY_EVENT_MESSAGE_ACTION,
        payload: {
          eventType,
          event,
          url: this.#url,
        } as RelayEventMessagePayload,
      },
      topOrigin,
    );
  }

  #filterOutLargeNetworkValues(networkEventData: NetworkEventData): NetworkEventData {
    const errors: RQNetworkEventErrorCodes[] = [];

    if (this.#options.ignoreMediaResponse && isMediaRequest(networkEventData.contentType)) {
      networkEventData.response = '';
    } else {
      const responseBodySize = getObjectSizeInBytes(networkEventData.response);

      if (responseBodySize > this.#options.maxPayloadSize) {
        networkEventData.response = '';
        errors.push(RQNetworkEventErrorCodes.RESPONSE_TOO_LARGE);
      }
    }

    const requestDataSize = getObjectSizeInBytes(networkEventData.requestData);
    if (requestDataSize > this.#options.maxPayloadSize) {
      networkEventData.requestData = '';
      errors.push(RQNetworkEventErrorCodes.REQUEST_TOO_LARGE);
    }

    return { ...networkEventData, errors };
  }
}
