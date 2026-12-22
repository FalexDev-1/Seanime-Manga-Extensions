/// <reference path="./manga-provider.d.ts" />

/**
 * ManhwaWeb (https://manhwaweb.com) manga provider for Seanime.
 *
 * The site is a SPA backed by a JSON API. Since October 2026 that API lives at
 * https://api.manhwaweb.com (the old Railway host was retired).
 *
 *   Search  : GET /manhwa/library?buscar=<q>&...&page=<n>
 *   Details : GET /manhwa/see/<mangaSlug>        -> { chapters: [{ chapter, link, create }] }
 *   Pages   : GET /chapters/see/<chapterSlug>    -> { chapter: { img: [url, ...] } }
 *
 * IDs used by this extension:
 *   manga id   = "<mangaSlug>"                    e.g. "el-maquina-91604803820"
 *   chapter id = "<mangaSlug>-<chapterNumber>"    e.g. "el-maquina-91604803820-12"
 */
class Provider {
    private api = "https://api.manhwaweb.com"
    private site = "https://manhwaweb.com"

    getSettings(): Settings {
        return {
            supportsMultiLanguage: false,
            supportsMultiScanlator: false,
        }
    }

    // ------------------------------------------------------------------ search

    async search(opts: QueryOptions): Promise<SearchResult[]> {
        const query = (opts.query ?? "").trim()
        if (!query) return []

        const results: SearchResult[] = []
        const seen = new Set<string>()

        // The library endpoint is paginated; two pages is plenty for title matching.
        for (let page = 0; page < 2; page++) {
            const params = [
                `buscar=${encodeURIComponent(query)}`,
                "estado=",
                "tipo=",
                "erotico=",
                "demografia=",
                "order_item=alfabetico",
                "order_dir=desc",
                `page=${page}`,
                "generes=",
            ].join("&")

            const data = await this.getJson<MWLibraryResponse>(`${this.api}/manhwa/library?${params}`)
            const items = data?.data ?? []

            for (const item of items) {
                const id = item._id ?? item.real_id
                if (!id || seen.has(String(id))) continue
                seen.add(String(id))

                const title = (item.the_real_name || item.name_esp || item._name || String(id)).trim()
                const synonyms = [item.name_esp, item._name, item.the_real_name]
                    .filter((s): s is string => !!s && s.trim().length > 0 && s.trim() !== title)
                    .map(s => s.trim())

                results.push({
                    id: String(id),
                    title,
                    synonyms: Array.from(new Set(synonyms)),
                    image: item._imagen || undefined,
                })
            }

            if (!data?.next || items.length === 0) break
        }

        return results
    }

    // ---------------------------------------------------------------- chapters

    async findChapters(mangaId: string): Promise<ChapterDetails[]> {
        const data = await this.getJson<MWDetailsResponse>(`${this.api}/manhwa/see/${encodeURIComponent(mangaId)}`)
        const raw = data?.chapters ?? []

        const byNumber = new Map<string, ChapterDetails & { _num: number }>()

        for (const ch of raw) {
            if (ch?.chapter === undefined || ch.chapter === null) continue

            const num = Number(ch.chapter)
            if (!isFinite(num)) continue

            const numStr = this.formatNumber(num)
            if (byNumber.has(numStr)) continue // keep first occurrence, drop duplicates

            // Use whatever the API gives as the chapter link: the last path segment is the chapter slug.
            let chapterId = `${mangaId}-${numStr}`
            if (typeof ch.link === "string" && ch.link.trim().length > 0) {
                const seg = ch.link.split(/[?#]/)[0].replace(/\/+$/, "").split("/").pop()
                if (seg) chapterId = decodeURIComponent(seg)
            }
            if (byNumber.size === 0) {
                console.log(`[ManhwaWeb] first chapter raw link="${ch.link}" -> id="${chapterId}"`)
            }

            byNumber.set(numStr, {
                _num: num,
                id: chapterId,
                url: `${this.site}/leer/${chapterId}`,
                title: `Capítulo ${numStr}`,
                chapter: numStr,
                index: 0,
                language: "es",
                updatedAt: ch.create ? this.toIsoDate(ch.create) : undefined,
            })
        }

        const chapters = Array.from(byNumber.values()).sort((a, b) => a._num - b._num)

        return chapters.map((c, i) => {
            const { _num, ...rest } = c
            return { ...rest, index: i }
        })
    }

    // ------------------------------------------------------------------- pages

    async findChapterPages(chapterId: string): Promise<ChapterPage[]> {
        // Try the id as-is first, then a few variants in case the slug format differs.
        const candidates = [chapterId]
        const m = chapterId.match(/^(.*?)-?(\d+(?:\.\d+)?)$/)
        if (m) {
            const base = m[1], num = m[2]
            candidates.push(`${base.replace(/-_/g, "_")}-${num}`)
            candidates.push(`${base.replace(/-_/g, "-")}-${num}`)
            candidates.push(`${base.replace(/-?_\d+$/, "")}-${num}`)
        }

        for (const id of Array.from(new Set(candidates))) {
            const data = await this.getJson<MWChapterResponse>(`${this.api}/chapters/see/${encodeURIComponent(id)}`)
            const images = (data?.chapter?.img ?? []).filter(u => typeof u === "string" && u.length > 0)
            if (images.length > 0) {
                return images.map((url, index) => ({
                    url,
                    index,
                    headers: { "Referer": `${this.site}/` },
                }))
            }
        }

        // Fallback (also fixes stale cached chapter ids): reload the series, find the chapter
        // by its number and use the link the site really gives.
        if (m) {
            const mangaId = m[1], num = Number(m[2])
            const details = await this.getJson<MWDetailsResponse>(`${this.api}/manhwa/see/${encodeURIComponent(mangaId)}`)
            const found = (details?.chapters ?? []).find(c => Number(c.chapter) === num)
            console.log(`[ManhwaWeb] fallback for ${chapterId}: chapter object = ${JSON.stringify(found)}`)
            if (!found) {
                console.log(`[ManhwaWeb] sample chapters = ${JSON.stringify((details?.chapters ?? []).slice(0, 2))}`)
            }
            const ids: string[] = []
            const link = typeof found?.link === "string" ? found.link : ""
            if (link) {
                const clean = link.split(/[?#]/)[0].replace(/\/+$/, "")
                ids.push(decodeURIComponent(clean.split("/").pop() ?? ""))
                ids.push(clean.replace(/^https?:\/\/[^/]+/, "").replace(/^\/?(leer|chapter|chapters|see)\//, ""))
            }
            for (const id of Array.from(new Set(ids.filter(x => x && !candidates.includes(x))))) {
                const data = await this.getJson<MWChapterResponse>(`${this.api}/chapters/see/${encodeURIComponent(id)}`)
                const images = (data?.chapter?.img ?? []).filter(u => typeof u === "string" && u.length > 0)
                if (images.length > 0) {
                    return images.map((url, index) => ({ url, index, headers: { "Referer": `${this.site}/` } }))
                }
            }
        }
        return []
    }

    // ----------------------------------------------------------------- helpers

    private async getJson<T>(url: string): Promise<T | null> {
        try {
            const res = await fetch(url, {
                method: "GET",
                headers: {
                    "Accept": "application/json",
                    "Referer": `${this.site}/`,
                    "Origin": this.site,
                },
            })
            if (!res.ok) {
                console.log(`[ManhwaWeb] ${res.status} for ${url}`)
                return null
            }
            return (await res.json()) as T
        } catch (e) {
            console.log(`[ManhwaWeb] request failed for ${url}: ${e}`)
            return null
        }
    }

    // 12 -> "12", 12.5 -> "12.5"
    private formatNumber(n: number): string {
        return Number.isInteger(n) ? String(n) : String(parseFloat(n.toFixed(2)))
    }

    // The API returns millisecond timestamps (sometimes as strings).
    private toIsoDate(value: number | string): string | undefined {
        const n = typeof value === "string" ? Number(value) : value
        const d = isFinite(n) ? new Date(n) : new Date(String(value))
        return isNaN(d.getTime()) ? undefined : d.toISOString()
    }
}

// --------------------------------------------------------------- API shapes

interface MWLibraryItem {
    _id?: string
    real_id?: string
    the_real_name?: string
    name_esp?: string
    _name?: string
    _imagen?: string
}

interface MWLibraryResponse {
    data?: MWLibraryItem[]
    next?: boolean
}

interface MWChapter {
    chapter?: number | string
    link?: string
    create?: number | string
}

interface MWDetailsResponse {
    name_esp?: string
    the_real_name?: string
    _imagen?: string
    chapters?: MWChapter[]
}

interface MWChapterResponse {
    chapter?: {
        img?: string[]
    }
}
