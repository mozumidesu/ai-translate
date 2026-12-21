export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const alias = url.pathname === '/builds/testing' || url.pathname.startsWith('/builds/testing/');
    const path = alias ? url.pathname.slice('/builds'.length) : url.pathname;
    if (path !== '/testing' && !path.startsWith('/testing/')) return new Response('Not found', {status:404});
    if (!['GET','HEAD'].includes(request.method)) return new Response('Method not allowed',{status:405,headers:{Allow:'GET, HEAD'}});
    if (path === '/testing') {url.pathname='/testing/'; return Response.redirect(url,308);}
    if (alias) url.pathname = path;
    const asset=await env.ASSETS.fetch(alias ? new Request(url,request) : request);
    if (!['/testing/build.json','/testing/ai-translate.meta.js','/testing/ai-translate.user.js'].includes(path)) return asset;
    const headers=new Headers(asset.headers); headers.set('Cache-Control','no-store');
    return new Response(asset.body,{status:asset.status,statusText:asset.statusText,headers});
  }
};
