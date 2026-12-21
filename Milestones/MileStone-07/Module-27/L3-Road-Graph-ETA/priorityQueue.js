// Binary min-heap. Each entry carries its own tentative travel time.
export class PriorityQueue {
  items = [];
  push(item) {
    const a = this.items;
    let i = a.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (a[parent].priority <= item.priority) break;
      a[i] = a[parent];
      i = parent;
    }
    a[i] = item;
  }
  pop() {
    const a = this.items,
      first = a[0],
      last = a.pop();
    if (a.length) {
      let i = 0;
      while (2 * i + 1 < a.length) {
        let j = 2 * i + 1;
        if (j + 1 < a.length && a[j + 1].priority < a[j].priority) j++;
        if (a[j].priority >= last.priority) break;
        a[i] = a[j];
        i = j;
      }
      a[i] = last;
    }
    return first;
  }
}
