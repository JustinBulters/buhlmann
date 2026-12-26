package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"path"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func testAssets(t *testing.T) map[string]asset {
	t.Helper()
	assets, err := loadAssets(site, "site")
	if err != nil {
		t.Fatal(err)
	}
	return assets
}

// do sends one request; headers are name, value pairs.
func do(h http.Handler, method, target string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, target, nil)
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func embedded(t *testing.T) map[string][]byte {
	t.Helper()
	files := map[string][]byte{}
	err := fs.WalkDir(site, "site", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		files[strings.TrimPrefix(name, "site")], err = fs.ReadFile(site, name)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

func TestEveryFileIsServed(t *testing.T) {
	h := handler(testAssets(t))
	files := embedded(t)
	files["/"] = files["/index.html"]
	for url, want := range files {
		ext := path.Ext(url)
		if url == "/" {
			ext = ".html"
		}
		w := do(h, "GET", url)
		if w.Code != 200 || w.Header().Get("Content-Type") != contentTypes[ext] || !bytes.Equal(w.Body.Bytes(), want) {
			t.Errorf("%s: status %d, type %q, %d bytes", url, w.Code, w.Header().Get("Content-Type"), w.Body.Len())
		}
		cache := "no-cache"
		if strings.HasPrefix(url, "/fonts/") {
			cache = "public, max-age=31536000, immutable"
		}
		if got := w.Header().Get("Cache-Control"); got != cache {
			t.Errorf("%s: Cache-Control %q", url, got)
		}
	}
}

func TestUnknownExtensionFails(t *testing.T) {
	files := fstest.MapFS{"site/a.exe": {Data: []byte("x")}}
	if _, err := loadAssets(files, "site"); err == nil {
		t.Fatal("no error for an unknown extension")
	}
}

func TestSecurityHeaders(t *testing.T) {
	h := handler(testAssets(t))
	for _, c := range []struct {
		method, target string
		status         int
	}{
		{"GET", "/", 200},
		{"GET", "/nope", 404},
		{"POST", "/", 405},
		{"OPTIONS", "*", 405},
		{"DELETE", "/healthz", 405},
	} {
		w := do(h, c.method, c.target)
		if w.Code != c.status {
			t.Errorf("%s %s: status %d, want %d", c.method, c.target, w.Code, c.status)
		}
		for k, v := range securityHeaders {
			if got := w.Header().Get(k); got != v {
				t.Errorf("%s %s: %s = %q", c.method, c.target, k, got)
			}
		}
		if c.status == 405 && w.Header().Get("Allow") != "GET, HEAD" {
			t.Errorf("%s %s: Allow = %q", c.method, c.target, w.Header().Get("Allow"))
		}
	}
}

func TestGzip(t *testing.T) {
	assets := testAssets(t)
	h := handler(assets)
	for url, a := range assets {
		for _, c := range []struct {
			accept string
			gzip   bool
		}{
			{"", false}, {"br", false}, {"gzip;q=0", false}, {"gzip; q=0.0, br", false},
			{"gzip", true}, {"br, GZIP;q=0.5", true}, {"deflate, gzip", true},
		} {
			w := do(h, "GET", url, "Accept-Encoding", c.accept)
			want := c.gzip && a.gz != nil
			if got := w.Header().Get("Content-Encoding") == "gzip"; got != want {
				t.Fatalf("%s %q: gzip = %v, want %v", url, c.accept, got, want)
			}
			if w.Header().Get("Vary") != "Accept-Encoding" || w.Header().Get("Content-Length") != strconv.Itoa(w.Body.Len()) {
				t.Errorf("%s %q: Vary or Content-Length wrong", url, c.accept)
			}
			if strings.HasSuffix(w.Header().Get("ETag"), `-gzip"`) != want {
				t.Errorf("%s %q: ETag %s", url, c.accept, w.Header().Get("ETag"))
			}
			body := w.Body.Bytes()
			if want {
				zr, err := gzip.NewReader(w.Body)
				if err != nil {
					t.Fatal(err)
				}
				if body, err = io.ReadAll(zr); err != nil {
					t.Fatal(err)
				}
			}
			if !bytes.Equal(body, a.body) {
				t.Errorf("%s %q: body differs", url, c.accept)
			}
		}
	}
	if assets["/js/app.js"].gz == nil || assets["/fonts/archivo.woff2"].gz != nil {
		t.Error("expected gzip for text and none for the font")
	}
}

func TestNotModified(t *testing.T) {
	h := handler(testAssets(t))
	plain := do(h, "GET", "/").Header().Get("ETag")
	zipped := do(h, "GET", "/", "Accept-Encoding", "gzip").Header().Get("ETag")
	for _, c := range []struct {
		match, accept string
		status        int
	}{
		{plain, "", 304},
		{"W/" + plain, "", 304},
		{`"other", ` + plain, "", 304},
		{"*", "", 304},
		{zipped, "gzip", 304},
		{plain, "gzip", 200},
		{zipped, "", 200},
		{`"other"`, "", 200},
	} {
		w := do(h, "GET", "/", "If-None-Match", c.match, "Accept-Encoding", c.accept)
		if w.Code != c.status || (c.status == 304 && w.Body.Len() != 0) {
			t.Errorf("If-None-Match %s (%q): status %d, want %d", c.match, c.accept, w.Code, c.status)
		}
	}
}

func TestHead(t *testing.T) {
	assets := testAssets(t)
	w := do(handler(assets), "HEAD", "/")
	if w.Code != 200 || w.Body.Len() != 0 || w.Header().Get("Content-Length") != strconv.Itoa(len(assets["/"].body)) {
		t.Errorf("status %d, %d bytes, Content-Length %s", w.Code, w.Body.Len(), w.Header().Get("Content-Length"))
	}
}

func TestOnlyFilesAreExposed(t *testing.T) {
	h := handler(testAssets(t))
	for _, target := range []string{
		"/../main.go", "/%2e%2e/main.go", "/js/../../main.go", "/main.go", "/go.mod",
		"/site/index.html", "/js", "/js/", "/fonts/", "//", "/index.html/",
	} {
		if w := do(h, "GET", target); w.Code != 404 || w.Body.String() != "404 page not found\n" {
			t.Errorf("%s: status %d", target, w.Code)
		}
	}
}

func TestHealthz(t *testing.T) {
	h := handler(testAssets(t))
	w := do(h, "GET", "/healthz")
	if w.Code != 200 || w.Body.String() != "ok" || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("status %d, body %q", w.Code, w.Body.String())
	}
	server := httptest.NewServer(h)
	addr := server.Listener.Addr().String()
	if err := healthcheck(addr); err != nil {
		t.Errorf("running server: %v", err)
	}
	server.Close()
	if err := healthcheck(addr); err == nil {
		t.Error("stopped server: no error")
	}
}

// Without a limit, a few thousand idle connections use more memory than the container may have.
func TestLimitListener(t *testing.T) {
	inner, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	l := newLimitListener(inner, 1)
	got := make(chan net.Conn, 2)
	ended := make(chan error, 1)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				ended <- err
				return
			}
			got <- c
		}
	}()
	for range 2 {
		c, err := net.Dial("tcp", inner.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
	}
	first := <-got
	select {
	case <-got:
		t.Fatal("second connection accepted above the limit")
	case <-time.After(100 * time.Millisecond):
	}
	first.Close()
	first.Close() // a double close must free one slot only
	<-got
	l.Close() // the only slot is taken: Accept must still return
	select {
	case <-ended:
	case <-time.After(time.Second):
		t.Fatal("Accept did not stop after Close")
	}
}

// Loading a resource from another server. A plain <a href> link is not a load.
var (
	link     = regexp.MustCompile(`(?i)<a\s[^>]*>`)
	external = regexp.MustCompile("(?i)(\\b(src|srcset|href)\\s*=|url\\(|\\bfrom\\b|\\bimport\\b\\s*\\(?|\\bfetch\\()\\s*[\"'`]?\\s*(https?:)?//")
)

func loadsExternal(text string) string {
	return external.FindString(link.ReplaceAllString(text, ""))
}

func TestNoExternalLoads(t *testing.T) {
	for _, bad := range []string{
		`<script src="https://example.com/x.js">`, `<link href=//example.com/x.css>`,
		`url('http://example.com/f.woff2')`, `import x from "https://example.com/x.js";`,
		`import("//example.com/x.js")`, `@import "https://example.com/x.css";`, "fetch(`https://example.com`)",
	} {
		if loadsExternal(bad) == "" {
			t.Errorf("not detected: %s", bad)
		}
	}
	for _, good := range []string{
		`<a href="https://example.com">x</a>`, `<svg xmlns="http://www.w3.org/2000/svg">`,
		`url("../fonts/x.woff2")`, `// see https://example.com`,
	} {
		if m := loadsExternal(good); m != "" {
			t.Errorf("false positive %q in %s", m, good)
		}
	}
	for name, body := range embedded(t) {
		switch path.Ext(name) {
		case ".html", ".css", ".js", ".svg":
			if m := loadsExternal(string(body)); m != "" {
				t.Errorf("%s loads from another server: %s", name, m)
			}
		}
	}
}
