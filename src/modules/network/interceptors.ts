import { CaptureRequestBodyOption, NetworkInterceptOptions, NetworkInterceptor } from './types';

export interface InterceptRecord {
  urlPattern: RegExp;
  interceptor: NetworkInterceptor;
  overrideResponse: boolean;
  captureRequestBody: CaptureRequestBodyOption;
}

const records: InterceptRecord[] = [];

export const addInterceptor = (
  urlPattern: RegExp,
  interceptor: NetworkInterceptor,
  options: boolean | NetworkInterceptOptions = false,
): void => {
  const { overrideResponse = false, captureRequestBody = false } =
    typeof options === 'object' && options !== null ? options : { overrideResponse: !!options };
  records.unshift({ urlPattern, interceptor, overrideResponse, captureRequestBody });
};

export const getInterceptRecordForUrl = (url: string): InterceptRecord => {
  return records.find(({ urlPattern }) => urlPattern.test(url));
};

export const clearInterceptors = (): void => {
  records.length = 0;
};
