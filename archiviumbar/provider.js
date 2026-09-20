/// <reference path="./manga-provider.d.ts" />

export default class Provider {

    constructor() {
        this.base = "https://archiviumbar.com"
    }

    getSettings() {
        return {
            supportsMultiLanguage: false,
            supportsMultiScanlator: false,
        }
    }

    _headers() {
        return {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": this.base + "/",
        }
    }

    async search(opts) {
        try {
            var query = (opts && opts.query) ? opts.query : ""
            if (!query) return []

            var url = this.base + "/?s=" + encodeURIComponent(query) + "&post_type=wp-manga"
            var res = await fetch(url, { headers: this._headers() })
            var html = await res.text()

            var results = []
            var seen = {}

            // Buscamos directamente los contenedores de los resultados de Madara
            var searchBlocks = html.split('class="c-tabs-item__content"')
            if (searchBlocks.length === 1) {
                searchBlocks = html.split('class="row c-tabs-item__content"')
            }

            for (var i = 1; i < searchBlocks.length; i++) {
                var block = searchBlocks[i]
                
                var linkM = block.match(/href="(https?:\/\/[^\/]+\/manga\/([^\/"]+)\/?)"/i)
                if (!linkM) continue

                var id = linkM[2]
                if (seen[id] || id === "manga") continue

                var titleM = block.match(/title="([^"]+)"/i) || block.match(/>([^<]+)<\/a><\/h3>/i)
                var rawTitle = titleM ? titleM[1].replace(/&#\d+;/g, "").trim() : id.replace(/[-_]/g, " ")

                seen[id] = true
                results.push({
                    id: id,
                    title: rawTitle,
                    image: "", // Seanime rellena esto con AniList
                    synonyms: []
                })
            }

            return results
        } catch (e) {
            return []
        }
    }

    async findChapters(seriesId) {
        try {
            var url = this.base + "/manga/" + seriesId + "/"
            var res = await fetch(url, { headers: this._headers() })
            var html = await res.text()

            var chapters = []
            var seen = {}
            
            // Madara agrupa los capítulos en 'wp-manga-chapter'
            var blocks = html.split('class="wp-manga-chapter')
            
            // Empezamos desde el índice 1 porque el 0 es basura antes del primer capítulo
            for (var i = 1; i < blocks.length; i++) {
                var block = blocks[i]
                
                var linkM = block.match(/href="(https?:\/\/[^\/]+\/manga\/[^\/]+\/([^\/"]+)\/?)"/i)
                if (!linkM) continue

                var chUrl = linkM[1]
                var chapterSlug = linkM[2]

                // Extraemos el texto del enlace (el título/número)
                var titleM = block.match(/>\s*([^<]+)\s*<\/a>/i)
                var rawTitle = titleM ? titleM[1].trim() : chapterSlug

                if (!chapterSlug || seen[chapterSlug]) continue
                seen[chapterSlug] = true

                var numM = rawTitle.match(/(\d+(?:\.\d+)?)/) || chapterSlug.match(/(\d+(?:\.\d+)?)/)
                var chNum = numM ? numM[1] : String(i)

                chapters.push({
                    id: seriesId + "/" + chapterSlug, 
                    url: chUrl,
                    title: rawTitle,
                    chapter: chNum,
                    index: 0, // Lo asignaremos abajo
                })
            }

            // Madara suele listar del más nuevo al más viejo, Seanime los quiere del 1 en adelante
            chapters.reverse()
            for (var j = 0; j < chapters.length; j++) {
                chapters[j].index = j
            }

            return chapters
        } catch (e) {
            return []
        }
    }

    async findChapterPages(chapterId) {
        try {
            var url = this.base + "/manga/" + chapterId + "/"
            var res = await fetch(url, { headers: this._headers() })
            var html = await res.text()

            var pages = []
            var seen = {}
            var idx = 0

            // Aislar la sección de lectura para evitar raspar banners o avatares
            var readContainer = html.split('class="reading-content"')[1] || html
            var imgRe = /<img[^>]+>/gi
            var m

            while ((m = imgRe.exec(readContainer)) !== null) {
                var imgTag = m[0]

                // LA TRAMPA DE MADARA: Orden de prioridad de los atributos para evadir Lazy Loading
                var srcMatch = imgTag.match(/data-src="([^"]+)"/i) || 
                               imgTag.match(/data-lazy-src="([^"]+)"/i) || 
                               imgTag.match(/src="([^"]+)"/i)

                if (srcMatch && srcMatch[1]) {
                    var imgUrl = srcMatch[1].trim()

                    // Saltar imágenes basura, placeholders base64, o transparentes
                    if (seen[imgUrl] || 
                        /base64|blank|transparent/i.test(imgUrl) || 
                        /\/(logo|icon|avatar|banner|ad|theme|plugins|wp-includes)\//i.test(imgUrl)) {
                        continue
                    }

                    seen[imgUrl] = true
                    pages.push({
                        url: imgUrl,
                        index: idx++,
                        headers: { "Referer": this.base + "/" }, // Vital para saltar bloqueos de "Hotlinking"
                    })
                }
            }

            return pages
        } catch (e) {
            return []
        }
    }
}
