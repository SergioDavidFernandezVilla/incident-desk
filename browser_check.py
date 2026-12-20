"""Local browser check of the exported Expo app, with isolated API storage."""
import functools
import http.server
import json
import pathlib
import subprocess
import tempfile
import threading
import urllib.request
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parent
api = 'http://127.0.0.1:18765'
web = 'http://127.0.0.1:18766'


class Assets(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Embedder-Policy', 'credentialless')
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        super().end_headers()

    def log_message(self, *args):
        pass


def suite():
    with tempfile.TemporaryDirectory() as storage, http.server.ThreadingHTTPServer(
        ('127.0.0.1', 18766), functools.partial(Assets, directory=root/'dist-web')
    ) as assets:
        threading.Thread(target=assets.serve_forever,daemon=True).start()
        server = subprocess.Popen(['node', str(root/'server.mjs')],cwd=storage,stdout=subprocess.PIPE,text=True)
        try:
            assert '18765' in server.stdout.readline()
            with sync_playwright() as p:
                browser = p.chromium.launch(channel='msedge',headless=True)
                a = browser.new_context(viewport={'width':390,'height':844}).new_page()
                b = browser.new_context(viewport={'width':390,'height':844}).new_page()
                route=api+'/**'
                a.route(route,lambda r:r.abort('internetdisconnected'))
                a.on('console', lambda m: print(m.text) if m.type in ('error','warning') else None)
                a.on('pageerror', lambda e: print(e))
                a.on('response', lambda r: print(r.status,r.url) if r.status>=400 else None)
                a.on('requestfailed', lambda r: print('failed',r.url,r.failure))
                a.goto(web)
                expect(a.get_by_role('button',name='Sync now')).to_be_enabled(timeout=15000)
                print('isolation', a.evaluate('crossOriginIsolated'), flush=True)
                title=a.get_by_role('textbox',name='Incident title')
                title.fill('Offline scanner')
                a.get_by_role('button',name='Add incident').click()
                expect(a.get_by_text('1 pending',exact=True)).to_be_visible()
                a.get_by_role('button',name='Sync now').click()
                expect(a.get_by_text('Could not connect.',exact=False)).to_be_visible()
                a.reload()
                expect(a.get_by_text('Offline scanner',exact=True)).to_be_visible()
                assert json.load(urllib.request.urlopen(api+'/incidents')) == []
                a.unroute(route)
                a.get_by_role('button',name='Sync now').click()
                expect(a.get_by_text('Synced · v1',exact=True)).to_be_visible()
                b.goto(web)
                b.get_by_role('button',name='Sync now').click()
                expect(b.get_by_text('Offline scanner',exact=True)).to_be_visible()
                for page,name in [(a,'Edited in A'),(b,'Edited in B')]:
                    page.get_by_role('button',name='Edit',exact=True).click()
                    page.get_by_role('textbox',name='Incident title').fill(name)
                    page.get_by_role('button',name='Save edit').click()
                a.get_by_role('button',name='Sync now').click()
                expect(a.get_by_text('Synced · v2',exact=True)).to_be_visible()
                b.get_by_role('button',name='Sync now').click()
                expect(b.get_by_text('Server: Edited in A',exact=True)).to_be_visible()
                b.get_by_role('button',name='Keep mine').click()
                b.get_by_role('button',name='Sync now').click()
                expect(b.get_by_text('Synced · v3',exact=True)).to_be_visible()
                records=json.load(urllib.request.urlopen(api+'/incidents'))
                assert len(records)==1 and records[0]['title']=='Edited in B'
                b.screenshot(path=str(root/'browser-proof.png'))
                browser.close()
                print(json.dumps({'offline_reload':True,'conflict_resolved':True,'records':1,'version':3}))
        finally:
            assets.shutdown()
            server.terminate()
            server.wait(timeout=10)


if __name__=='__main__':
    suite()
