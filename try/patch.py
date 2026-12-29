# patch.py <browser-proof.mjs> <out>: the same proof on a page that is served already, at $PAGE_SITE
import sys,re
s=open(sys.argv[1]).read()
def rep(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a); s=s.replace(a,b)
rep("  const { site, site6 } = await servePages();\n","  const { site, site6 } = { site: process.env.PAGE_SITE, site6: undefined };\n")
# a release's own page, which is there once that release is published
i=s.index("  {\n    const connector = await startConnector({ page: RELEASE });"); j=s.index("\n  }\n",i)+5
s=s[:i]+s[j:]
# somebody else's page with this one in a frame, which only a site of this script's own can be
i=s.index("    const framed = await open(`${site}/framed`);"); j=s.index("    await framed.context.close();\n",i)+len("    await framed.context.close();\n")
s=s[:i]+s[j:]
open(sys.argv[2],'w').write(s)
