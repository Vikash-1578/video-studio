declare module 'google-trends-api' {
  interface TrendsOptions {
    keyword: string;
    startTime: Date;
    endTime: Date;
  }

  interface GoogleTrendsApi {
    interestOverTime(options: TrendsOptions): Promise<string>;
    relatedQueries(options: TrendsOptions): Promise<string>;
  }

  const googleTrendsApi: GoogleTrendsApi;
  export default googleTrendsApi;
}
