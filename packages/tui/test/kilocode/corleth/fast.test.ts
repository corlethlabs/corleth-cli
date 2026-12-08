import {expect,test} from "bun:test"
import {fastTarget,fastCommand} from "../../../src/kilocode/corleth/fast"
test("Fast is paused across every family",()=>{
 const normal="corleth-labs/orren-3-turbo",fast=normal+":fast"
 expect(fastTarget(normal)).toBeUndefined()
 expect(fastTarget(fast)).toBeUndefined()
 expect(fastTarget("corleth-labs/orren-2-pro")).toBeUndefined()
 expect(fastTarget("corleth-labs/orren-3")).toBeUndefined()
 expect(fastTarget("corleth-labs/orren-3:fast")).toBeUndefined()
 expect(fastTarget("corleth-labs/orren-3-max")).toBeUndefined()
 expect(fastCommand(()=>"corleth-labs/orren-3-max",()=>{}).hidden).toBe(true)
 let selected=normal
 const command=fastCommand(()=>selected,id=>{selected=id})
 expect(command.slashName).toBe("fast")
 expect(command.hidden).toBe(true)
 command.run();expect(selected).toBe(normal)
 command.run();expect(selected).toBe(normal)
})
