// jsdom ships without types and @types/jsdom is not a dependency; tests only use
// `new JSDOM(html, { url }).window`.
declare module 'jsdom';
