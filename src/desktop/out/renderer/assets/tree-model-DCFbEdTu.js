function e(e){return!e.includes(`\\`)&&!e.startsWith(`/`)&&!e.endsWith(`/`)&&!e.includes(`//`)?e:e.replaceAll(`\\`,`/`).replace(/^\/+|\/+$/g,``).replace(/\/{2,}/g,`/`)}var t=e=>e===`add`?`added`:e===`del`?`deleted`:`modified`;function n(t){
 const paths=[],originalByPath=new Map,directories=new Set,untrackedDirs=new Set,files=new Set;
 for(const raw of t){
  const directory=raw.endsWith("/")||raw.endsWith("\\"),path=e(raw);
  if(!path||(directory?untrackedDirs:files).has(path))continue;
  const last=path.lastIndexOf("/");
  if(last>0&&!directories.has(path.slice(0,last))){
   for(let at=path.indexOf("/");at!==-1;at=path.indexOf("/",at+1))directories.add(path.slice(0,at))
  }
  if(directory){
   directories.add(path);untrackedDirs.add(path);paths.push(path+"/")
  }else{
   files.add(path);
   if(raw!==path)originalByPath.set(path,raw);
   paths.push(path)
  }
 }
 return{paths,originalByPath,directories,untrackedDirs,files,total:directories.size+files.size}
}
function r(e,t){let n=new Set;for(let r of e.directories)(e.untrackedDirs.has(r)?t(r)===!0:t(r)!==!1)||n.add(r);return n}function i(t,n){let r=[],i=new Set,a=[],o=new Set,s=new Map,c=new Set,l=new Map,u=new Set,d=[``];for(let cursor=0;cursor<d.length;cursor++)for(let f of t(d[cursor])){let t=e(f.path);if(!(!t||u.has(t))){if(u.add(t),s.set(t,f),l.set(t,l.size),f.type===`directory`){let e=`${t}/`;r.push(e),i.add(e),f.ignored&&c.add(e),n(t)&&(a.push(e),o.add(e),d.push(f.path));continue}r.push(t),i.add(t),f.ignored&&c.add(t)}}return{paths:r,pathSet:i,expandedDirs:a,expandedSet:o,nodesByPath:s,ignoredPaths:c,orderByPath:l}}function a(n){let r=new Map;for(let[i,a]of n??[]){let n=e(i);n&&r.set(n,t(a))}return r}function o(e,t){let n=new Map;for(let e of t)n.set(e,`ignored`);for(let[t,r]of e)n.set(t,r);return n}function s(e,t){if(e.kinds!==t.kinds)return u(e,t);let n=[],r=[];for(let r of e.ignored)!t.ignored.has(r)&&!t.kinds.has(r)&&n.push(r);for(let n of t.ignored)!e.ignored.has(n)&&!t.kinds.has(n)&&r.push({path:n,status:`ignored`});return{remove:n,set:r}}function c(e,t){if(e===t)return!0;if((e?.size??0)!==(t?.size??0))return!1;for(let[n,r]of e??[])if(t?.get(n)!==r)return!1;return!0}function l(e,t){if(e===t)return!0;if(e.size!==t.size)return!1;for(let n of e)if(!t.has(n))return!1;return!0}function u(prev,next){
 const remove=[],set=[];
 // The original merged maps visit ignored paths first. Explicit Git states win.
 if(prev.ignored!==next.ignored){
  for(const path of prev.ignored)if(!next.ignored.has(path)&&!next.kinds.has(path))remove.push(path)
 }
 for(const path of prev.kinds.keys()){
  if(!prev.ignored.has(path)&&!next.kinds.has(path)&&!next.ignored.has(path))remove.push(path)
 }
 for(const path of next.ignored){
  const status=next.kinds.has(path)?next.kinds.get(path):"ignored";
  const old=prev.kinds.has(path)?prev.kinds.get(path):prev.ignored.has(path)?"ignored":void 0;
  if(old!==status)set.push({path,status})
 }
 for(const [path,status] of next.kinds){
  if(next.ignored.has(path))continue;
  const old=prev.kinds.has(path)?prev.kinds.get(path):prev.ignored.has(path)?"ignored":void 0;
  if(old!==status)set.push({path,status})
 }
 return{remove,set}
}
export{r as a,e as c,i,c as l,o as n,s as o,a as r,t as s,n as t,l as u};
//# sourceMappingURL=tree-model-DCFbEdTu.js.map