import unittest
from engine import Run, Rules, aggregate, calculate, sample
from test_pine import make, SCRIPT

class IntervalTests(unittest.TestCase):
    def setUp(self):
        self.q=Run(source="Sample",symbol="RELIANCE",begin="2025-01-01",end="2025-03-31",cost=3,rules=Rules(name="Test",mode="Moving average cross",body=0,stop='Off'))
        self.raw=sample(self.q)

    def test_grouping(self):
        for size,count in [(5,75),(15,25),(60,7)]:
            bars,dropped=aggregate(self.raw.head(150),size)
            self.assertEqual(dropped,0)
            self.assertEqual(len(bars),count*2)
            chunk=self.raw.head(size//5)
            self.assertEqual(bars.row(0),(chunk["time"][-1],chunk["open"][0],chunk["high"].max(),chunk["low"].min(),chunk["close"][-1],chunk["volume"].sum()))
            self.assertEqual(bars["time"][count-1].strftime("%H:%M"),"15:30")
            self.assertEqual(bars["open"][count],self.raw["open"][75])
            if size==60:
                self.assertEqual(bars["volume"][6],self.raw["volume"][72:75].sum())

    def test_missing(self):
        bars,dropped=aggregate(self.raw.slice(1,74),60)
        self.assertEqual((len(bars),dropped),(6,1))
        self.assertEqual(bars["time"][0].strftime("%H:%M"),"11:15")

    def test_cutoff_and_zero_cost(self):
        saved=self.q.rules.model_dump()
        prices={d.isoformat(timespec="minutes"):p for d,p in self.raw.select(["time","close"]).iter_rows()}
        for interval in [5,15,60]:
            q=self.q.model_copy(update={"interval":interval})
            regular=calculate(q,self.raw)
            free=calculate(q.model_copy(update={"zero_cost":True}),self.raw)
            self.assertGreater(regular["charges"],0)
            self.assertEqual(free["charges"],0)
            self.assertEqual(free["net"],regular["gross"])
            self.assertEqual(free["gross"],regular["gross"])
            self.assertFalse(any(free["fees"].values()))
            self.assertEqual(len(free["trades"]),len(regular["trades"]))
            squares=[t for t in free["trades"] if t["reason"]=="Square-off"]
            self.assertTrue(squares)
            for t in squares:
                self.assertEqual(t["exit"][11:],"15:00")
                self.assertEqual(t["fill"],prices[t["exit"]])
            self.assertEqual(q.rules.model_dump(),saved)

    def test_pine(self):
        q=make(SCRIPT).model_copy(update={'interval':60,'zero_cost':True})
        result=calculate(q,sample(q))
        self.assertEqual(len(result['bars']),35)
        self.assertEqual(result['charges'],0)
