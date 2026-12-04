// Chromium MediaRecorder uses unknown-length Segment and Cluster containers.
// Wire chunks and even complete dataavailable events can end inside a Matroska
// element. Walk only element headers and skip compressed payload bytes.
function vintWidth(first, max) {
  for (let i=1; i<=max; i++) if (first & (0x100 >> i)) return i;
  return 0;
}

export class WebmPrefix {
  constructor() {
    this.total=0;
    this.next=0;
    this.mediaEnd=0;
    this.stage='header';
  }

  add(bytes) {
    const start=this.total;
    this.total+=bytes.length;
    while (this.stage && this.next<=this.total) {
      if (this.blockEnd && this.blockEnd<=this.total) {
        this.mediaEnd=this.blockEnd;
        this.blockEnd=0;
      }
      if (this.next===this.total) break;
      let head;
      if (this.pending) {
        head=new Uint8Array(Math.min(12,this.pending.length+bytes.length));
        head.set(this.pending);
        head.set(bytes.subarray(0,head.length-this.pending.length),this.pending.length);
        this.pending=null;
      } else head=bytes.subarray(this.next-start,this.next-start+12);
      const idBytes=vintWidth(head[0],4);
      if (!idBytes) { this.stage=null; break; }
      const sizeBytes=head.length>idBytes ? vintWidth(head[idBytes],8) : 0;
      if (head.length<=idBytes || (sizeBytes && head.length<idBytes+sizeBytes)) {
        this.pending=head.slice();
        break;
      }
      if (!sizeBytes) { this.stage=null; break; }
      let id=0;
      for(let i=0;i<idBytes;i++) id=id*256+head[i];
      const mask=(0x100>>sizeBytes)-1;
      let size=head[idBytes]&mask, unknown=size===mask;
      for(let i=idBytes+1;i<idBytes+sizeBytes;i++) {
        size=size*256+head[i]; unknown &&= head[i]===255;
      }
      this.next+=idBytes+sizeBytes;
      if (this.stage==='header' && id===0x1a45dfa3 && !unknown) this.stage='segment';
      else if (this.stage==='segment' && id===0x18538067 && unknown) { this.stage='metadata'; continue; }
      else if ((this.stage==='metadata' || this.stage==='cluster') && id===0x1f43b675 && unknown && this.hasTracks) {
        this.stage='cluster'; continue;
      } else if (this.stage==='metadata' && !unknown) {
        if (id===0x1654ae6b) this.hasTracks=true;
      } else if (this.stage==='cluster' && !unknown) {
        if ((id===0xa3 || id===0xa0) && size>=4) this.blockEnd=this.next+size;
        else if (![0xe7,0xa7,0xab,0xec,0xbf,0x5854].includes(id)) { this.stage=null; break; }
      } else { this.stage=null; break; }
      if (!Number.isSafeInteger(size) || size>4*1024**3) { this.stage=null; break; }
      this.next+=size;
    }
  }
}
