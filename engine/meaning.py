"""Search transcript passages by multilingual embedding similarity."""
import hashlib
import re
from pathlib import Path
from models import Encoder, np, unit

STOP = re.compile(r'[.!?…。！？][»”"\')\]]*$')


def sentences(rows):
    groups = []
    for r in rows:
        a, b, text = r["start"], r["end"], r["text"].strip()
        if not text:
            continue
        if groups:
            prev = groups[-1]
            if (a-prev[1] < 550 and b-prev[0] <= 7000 and len(prev[2])+len(text) < 225
                    and not STOP.search(prev[2])):
                prev[1] = max(prev[1],b)
                prev[2] += " "+text
                continue
        groups.append([a,b,text])
    return groups


def embeddings(texts, query, cache, report):
    key = hashlib.sha256("\0".join(texts).encode("utf-8")).hexdigest()
    filename = Path(cache)/"topics.npz"
    matrix = None
    if filename.exists():
        with np.load(filename, allow_pickle=False) as data:
            if str(data["fingerprint"]) == key:
                matrix = data["features"]
    encoder = Encoder() if query or matrix is None else None
    if matrix is None:
        chunks = []
        for start in range(0,len(texts),16):
            report(5+int(start/len(texts)*75))
            chunks.append(encoder(texts[start:start+16]))
        matrix = np.concatenate(chunks)
        tmp = filename.with_suffix(".tmp.npz")
        np.savez(tmp, fingerprint=key,features=matrix)
        tmp.replace(filename)
    return matrix, encoder([query])[0] if query else None


def windows(groups, features, query, length, report):
    # A passage is scored both by its overall subject and its best sentence.
    # A topic boundary can terminate the clip before the target duration.
    n = len(groups)
    adjacent = (features[:-1]*features[1:]).sum(axis=1)
    central = features @ unit(features.mean(axis=0))
    affinity = features @ query if query is not None else central
    if query is not None and affinity.max() < .22:
        return []
    cutoff = max(.22, float(affinity.max())-.23)
    prefix = np.vstack((np.zeros((1,features.shape[1]),np.float32),features.cumsum(axis=0)))
    candidates = []
    for i, (start,_,first) in enumerate(groups):
        if i%128==0:
            report(81+int(14*i/n))
        clean = i==0 or start-groups[i-1][1]>=400 or STOP.search(groups[i-1][2])
        end, best, peak = start, None, i
        for j in range(i,min(i+120,n)):
            a,b,text = groups[j]
            if a-end>3000:
                break
            end=max(b,end)
            span=end-start
            if span>1.45*length and i!=j:
                break
            if affinity[j]>affinity[peak]:
                peak=j
            if span<min(length*.32,4000,groups[-1][1]*.5) or span<100:
                continue
            if query is not None and affinity[peak]<cutoff:
                continue
            if j+1<n and groups[j+1][0]<end:
                continue
            if span>1.45*length:
                break
            size=j-i+1
            summed=prefix[j+1]-prefix[i]
            norm=max(1e-6,float(np.linalg.norm(summed)))
            # Exclude each sentence's self-similarity.
            cohesion=(norm**2-size)/(size*(size-1)) if size>1 else .27
            edge= j+1==n or groups[j+1][0]-end>=600 or STOP.search(text)
            separation=(1.-adjacent[j]) if j+1<n else .85
            score=(.32*(1-abs(span-length)/length) + .09*bool(clean)
                   + .12*bool(edge) + .11*separation + .17*cohesion)
            if query is not None:
                score+=1.35*float(affinity[peak])+1.2*float(summed@query)/norm
            else:
                score+=.28*float(affinity[peak])+.16*float(central[i])+.08*('?' in first)
            if best is None or score>best[0]:
                best=(score,j,peak,end,summed/norm)
        if best:
            score,j,peak,end,vector=best
            candidates.append((score,start,end,groups[peak][2],vector))
    return candidates


def choose(candidates, count, query, duration):
    if not candidates:
        return []
    scores = np.asarray([c[0] for c in candidates],np.float32)
    vectors = np.stack([c[4] for c in candidates])
    starts = np.asarray([c[1] for c in candidates])
    ends = np.asarray([c[2] for c in candidates])
    chosen, penalty = [], np.zeros(len(scores))
    for _ in range(count):
        k=int(np.argmax(scores-penalty))
        if not np.isfinite(scores[k]):
            break
        _,a,b,text,_=candidates[k]
        reason="Близко к теме «"+query[:90]+"»" if query else "Связная тема · ключевая реплика"
        chosen.append(dict(start=a,end=min(duration,b),name=text[:64],reason=reason,
                           excerpt=text[:200]+("…" if len(text)>200 else "")))
        similarity = vectors@vectors[k]
        scores[((starts<b)&(ends>a)) | (similarity>.89)] = -np.inf
        penalty = np.maximum(penalty, .34*similarity)
    return chosen


def search(job,report):
    groups=sentences(job["rows"])
    if not groups:
        return []
    query=job["query"].strip()
    matrix,target=embeddings([g[2] for g in groups],query,job["cache"],report)
    report(81)
    candidates=windows(groups,matrix,target,job["length"],report)
    report(97)
    return choose(candidates,job["count"],query,job["duration"])
