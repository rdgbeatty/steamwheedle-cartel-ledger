-- Reads item data the game client already serves to every addon (GetItemInfo)
-- for the IDs listed in Requests.lua. Results are written to SavedVariables
-- when the UI reloads or the player logs out. Run /ledgerprobe, wait for
-- "done", then /reload.
local ADDON = ...
local BATCH, TICK, QUIET, PASSES = 25, 0.1, 5, 4

local getInfo = (C_Item and C_Item.GetItemInfo) or GetItemInfo
local request = (C_Item and C_Item.RequestLoadItemDataByID) or function() end

local frame = CreateFrame("Frame")
local wanted, queue, pending, results, failed = {}, {}, 0, nil, nil
local running, pass, lastEvent, total = false, 0, 0, 0

local function say(text) DEFAULT_CHAT_FRAME:AddMessage("|cffd4a64aLedger probe:|r " .. text) end

local function record(id)
  local name, _, quality, itemLevel, minLevel, _, _, stackCount, equipLoc, _, sellPrice, classID, subclassID = getInfo(id)
  if not name then return false end
  results[id] = { name = name, quality = quality, itemLevel = itemLevel, minLevel = minLevel,
    stackCount = stackCount, equipLoc = equipLoc, sellPrice = sellPrice, classID = classID, subclassID = subclassID }
  if wanted[id] then wanted[id] = nil; pending = pending - 1 end
  return true
end

local function finish()
  running = false
  frame:SetScript("OnUpdate", nil)
  local missing = {}
  for id in pairs(wanted) do missing[#missing + 1] = id end
  table.sort(missing)
  local db = LedgerItemProbeDB
  db.results, db.missing, db.failed = results, missing, failed
  db.completedAt = time()
  db.build = { GetBuildInfo() }
  db.requestsGeneratedAt = LedgerItemProbeRequests.generatedAt
  say(string.format("done: %d of %d items read, %d without data. Type /reload to save.", total - #missing, total, #missing))
end

local elapsed = 0
local function tick(_, dt)
  elapsed = elapsed + dt
  if elapsed < TICK then return end
  elapsed = 0
  local sent = 0
  while sent < BATCH and #queue > 0 do
    local id = table.remove(queue)
    if wanted[id] and not record(id) then request(id); sent = sent + 1 end
  end
  if #queue == 0 and GetTime() - lastEvent > QUIET then
    if pending == 0 or pass >= PASSES then return finish() end
    pass = pass + 1
    for id in pairs(wanted) do queue[#queue + 1] = id end
    lastEvent = GetTime()
    say(string.format("pass %d: retrying %d items.", pass + 1, pending))
  end
end

frame:RegisterEvent("ADDON_LOADED")
frame:RegisterEvent("GET_ITEM_INFO_RECEIVED")
frame:SetScript("OnEvent", function(_, event, a, b)
  if event == "ADDON_LOADED" and a == ADDON then
    LedgerItemProbeDB = LedgerItemProbeDB or {}
  elseif event == "GET_ITEM_INFO_RECEIVED" and running and wanted[a] then
    lastEvent = GetTime()
    if b == false then failed[a] = true elseif record(a) and pending % 250 == 0 then
      say(string.format("%d items left.", pending))
    end
  end
end)

SLASH_LEDGERPROBE1 = "/ledgerprobe"
SlashCmdList.LEDGERPROBE = function()
  if running then return say(string.format("already running, %d items left.", pending)) end
  local ids = LedgerItemProbeRequests and LedgerItemProbeRequests.ids
  if type(ids) ~= "table" or #ids == 0 then return say("Requests.lua has no item IDs.") end
  wanted, queue, results, failed, pending, total, pass = {}, {}, {}, {}, 0, 0, 0
  for _, id in ipairs(ids) do
    if not wanted[id] then wanted[id] = true; queue[#queue + 1] = id; pending = pending + 1; total = total + 1 end
  end
  running, lastEvent = true, GetTime()
  say(string.format("reading %d items from the game client.", total))
  frame:SetScript("OnUpdate", tick)
end
