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
 *   chapter id = "<mangaSlug>-<chapterNumber>_<version>"  e.g. "el-maquina-91604803820-12_01" (from versions[0].link)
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

            // The API now returns { chapter, img: [], versions: [{ link, joint, create }] }.
            // The chapter slug is the last part of the version link, e.g. "<manga>-28_01".
            const version = this.pickVersion(ch)
            let chapterId = `${mangaId}-${numStr}_01`
            if (version?.link) {
                const seg = this.slugFromLink(version.link)
                if (seg) chapterId = seg
            }
            const created = version?.create ?? ch.create

            byNumber.set(numStr, {
                _num: num,
                id: chapterId,
                url: `${this.site}/leer/${chapterId}`,
                title: `Capítulo ${numStr}`,
                chapter: numStr,
                index: 0,
                language: "es",
                updatedAt: created ? this.toIsoDate(created) : undefined,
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
        const candidates: string[] = [chapterId]
        // Old cached ids look like "<manga>-28" (no version suffix): add "_01".
        if (!/_\d+$/.test(chapterId)) candidates.push(`${chapterId}_01`)

        const tryIds = async (ids: string[]): Promise<ChapterPage[]> => {
            for (const id of Array.from(new Set(ids))) {
                const data = await this.getJson<MWChapterResponse>(`${this.api}/chapters/see/${encodeURIComponent(id)}`)
                const images = (data?.chapter?.img ?? []).filter(u => typeof u === "string" && u.length > 0)
                if (images.length > 0) {
                    return images.map((url, index) => ({ url, index, headers: { "Referer": `${this.site}/` } }))
                }
            }
            return []
        }

        let pages = await tryIds(candidates)
        if (pages.length > 0) return pages

        // Fallback: reload the series, find the chapter by number and try every version link.
        const m = chapterId.match(/^(.*?)-(\d+(?:\.\d+)?)(?:_\d+)?$/)
        if (m) {
            const mangaId = m[1], num = Number(m[2])
            const details = await this.getJson<MWDetailsResponse>(`${this.api}/manhwa/see/${encodeURIComponent(mangaId)}`)
            const found = (details?.chapters ?? []).find(c => Number(c.chapter) === num)
            console.log(`[ManhwaWeb] fallback for ${chapterId}: ${JSON.stringify(found)}`)
            const ids = (found?.versions ?? [])
                .map(v => (v.link ? this.slugFromLink(v.link) : ""))
                .filter(x => x && !candidates.includes(x))
            pages = await tryIds(ids)
        }
        return pages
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

    private pickVersion(ch: MWChapter): MWVersion | undefined {
        const vs = (ch.versions ?? []).filter(v => v && typeof v.link === "string" && v.link.length > 0)
        if (vs.length > 0) return vs[0]
        if (typeof ch.link === "string" && ch.link.length > 0) return { link: ch.link, create: ch.create }
        return undefined
    }

    // "https://manhwaweb.com/leer/<slug>?x" -> "<slug>"
    private slugFromLink(link: string): string {
        const seg = link.split(/[?#]/)[0].replace(/\/+$/, "").split("/").pop() ?? ""
        try { return decodeURIComponent(seg) } catch { return seg }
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

interface MWVersion {
    link?: string
    create?: number | string
    joint?: { _id?: number | string; tipo?: string; name?: string }[]
}

interface MWChapter {
    chapter?: number | string
    link?: string // legacy shape
    create?: number | string // legacy shape
    versions?: MWVersion[]
    img?: string[]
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
