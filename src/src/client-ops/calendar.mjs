const MINUTE = 60_000;

export class WorkingCalendar {
  constructor({ timeZone, startHour, endHour, weekdays = [1, 2, 3, 4, 5], holidays = [] }) {
    if (!timeZone || !Number.isInteger(startHour) || !Number.isInteger(endHour) || startHour < 0 || endHour > 24 || startHour >= endHour) {
      throw new Error('WORKING_CALENDAR_REQUIRED');
    }
    this.format = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    this.weekdays = new Set(weekdays); this.holidays = new Set(holidays);
    if (!this.weekdays.size || [...this.weekdays].some(n => n < 1 || n > 7)) throw new Error('INVALID_WEEKDAYS');
    this.startHour = startHour; this.endHour = endHour;
  }
  parts(at) {
    const p = Object.fromEntries(this.format.formatToParts(new Date(at)).map(x => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1, hour: Number(p.hour) };
  }
  day(at) { return this.parts(at).day; }
  isWorking(at) {
    const p = this.parts(at);
    return this.weekdays.has(p.weekday) && !this.holidays.has(p.day) && p.hour >= this.startHour && p.hour < this.endHour;
  }
  addMinutes(at, minutes) {
    let t = new Date(at).getTime(), remaining = minutes * MINUTE;
    if (!Number.isFinite(t) || !Number.isFinite(remaining) || remaining < 0) throw new Error('INVALID_WORKING_TIME');
    // Step to minute boundaries so a Friday 17:59:30 start preserves seconds.
    let steps = 0;
    while (remaining > 0) {
      if (++steps > 600_000) throw new Error('WORKING_CALENDAR_HORIZON');
      const step = MINUTE - ((t % MINUTE + MINUTE) % MINUTE);
      if (this.isWorking(t)) { const used = Math.min(step, remaining); remaining -= used; t += used; }
      else t += step;
    }
    return new Date(t).toISOString();
  }
  nextWorkingDay(at) {
    let t = Math.floor(new Date(at).getTime() / MINUTE) * MINUTE + MINUTE;
    const day = this.day(at);
    for (let n = 0; n < 40_000; n++, t += MINUTE) {
      if (this.day(t) !== day && this.isWorking(t)) return new Date(t).toISOString();
    }
    throw new Error('WORKING_CALENDAR_HORIZON');
  }
}
