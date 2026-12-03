export const isMediaRequest = (contentType: string): boolean => {
  const regexExp = /^(image|audio|video)\/.+$/gi;
  return regexExp?.test(contentType);
};

/**
 * Number of bytes the string takes in UTF-8: the same count `new TextEncoder().encode(str).length`
 * gives, without allocating the encoded copy. A lone surrogate counts as 3 bytes, because
 * TextEncoder encodes it as U+FFFD.
 */
export const getUtf8ByteLength = (str: string): number => {
  let bytes = 0;

  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        // a surrogate pair is one code point outside the BMP: 4 bytes
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }

  return bytes;
};

export const getObjectSizeInBytes = (obj): number => {
  if (!obj) {
    return NaN;
  }

  let stringifiedObj: string = obj;
  try {
    if (typeof obj !== 'string') {
      stringifiedObj = JSON.stringify(obj);
    }
  } catch (e) {
    return NaN;
  }

  if (typeof stringifiedObj !== 'string') {
    return NaN;
  }

  return getUtf8ByteLength(stringifiedObj);
};
