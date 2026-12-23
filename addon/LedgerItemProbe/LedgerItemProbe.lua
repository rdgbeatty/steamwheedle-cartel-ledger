-- Reads item data the game client already serves to every addon, for the IDs in
-- Requests.lua, then compares the tooltips of versions of one item that differ only
-- by where they came from. Results are written to SavedVariables when the UI reloads
-- or the player logs out. Run /ledgerprobe, wait for "done", then /reload.
-- Only static item data is saved.
local ADDON = ...
local BATCH, TICK, QUIET, PASSES = 25, 0.1, 5, 4
-- Version checks: seconds and items per frame, rereads of a mismatch, and full texts kept.
local FRAME_TIME, FRAME_ITEMS, REREADS, TEXTS, SAMPLES = 0.008, 20, 3, 300, 10
-- Link levels to read. Content tuning can scale an item with the level in its link.
local LEVELS = { 60, 20 }

local getInfo = (C_Item and C_Item.GetItemInfo) or GetItemInfo
local getLevel = (C_Item and C_Item.GetDetailedItemLevelInfo) or GetDetailedItemLevelInfo or function() end
local request = (C_Item and C_Item.RequestLoadItemDataByID) or function() end
local clock = GetTimePreciseSec or GetTime

local frame = CreateFrame("Frame")
local wanted, keep, queue, pending, results, failed = {}, {}, {}, 0, nil, nil
local running, pass, lastEvent, total = false, 0, 0, 0
local missing, origins, work, again, attempt, warmed, waitUntil, example, scanner

local function say(text) DEFAULT_CHAT_FRAME:AddMessage("|cffd4a64aLedger probe:|r " .. text) end

local function record(id)
  local name, _, quality, itemLevel, minLevel, _, _, stackCount, equipLoc, _, sellPrice, classID, subclassID = getInfo(id)
  if not name then return false end
  if keep[id] then
    results[id] = { name = name, quality = quality, itemLevel = itemLevel, minLevel = minLevel,
      stackCount = stackCount, equipLoc = equipLoc, sellPrice = sellPrice, classID = classID, subclassID = subclassID }
  end
  if wanted[id] then wanted[id] = nil; pending = pending - 1 end
  return true
end

local function split(text, separator)
  local parts = {}
  for part in (text .. separator):gmatch("([^" .. separator .. "]*)" .. separator) do parts[#parts + 1] = part end
  return parts
end

-- item:id:enchant:gem1-4:suffix:unique:linkLevel:spec:modifierMask:context:bonusCount:bonuses:modifierCount:type:value
local function itemString(id, version, level)
  local parts = { "item", id, "", "", "", "", "", "", "", level, "", "", version.context }
  for _, list in ipairs({ version.bonuses, version.modifiers }) do
    parts[#parts + 1] = #list > 0 and #list or ""
    for _, value in ipairs(list) do parts[#parts + 1] = value end
  end
  return table.concat(parts, ":")
end

-- "context;bonus,bonus;type:value,type:value"
local function parseVersion(text)
  local fields = split(text, ";")
  local version = { text = text, context = fields[1], bonus = fields[2], bonuses = {}, modifiers = {} }
  if fields[2] ~= "" then version.bonuses = split(fields[2], ",") end
  if fields[3] ~= "" then
    for _, pair in ipairs(split(fields[3], ",")) do version.modifiers[#version.modifiers + 1] = pair end
  end
  return version
end

local function tooltipText(link)
  local lines = {}
  if C_TooltipInfo and C_TooltipInfo.GetHyperlink then
    local data = C_TooltipInfo.GetHyperlink(link)
    for _, line in ipairs(data and data.lines or {}) do
      if TooltipUtil and TooltipUtil.SurfaceArgs and line.args then TooltipUtil.SurfaceArgs(line) end
      lines[#lines + 1] = (line.leftText or "") .. (line.rightText and line.rightText ~= "" and " | " .. line.rightText or "")
    end
  else
    scanner = scanner or CreateFrame("GameTooltip", "LedgerItemProbeTooltip", nil, "GameTooltipTemplate")
    scanner:SetOwner(UIParent, "ANCHOR_NONE")
    scanner:SetHyperlink(link)
    for i = 1, scanner:NumLines() do
      local left, right = _G["LedgerItemProbeTooltipTextLeft" .. i], _G["LedgerItemProbeTooltipTextRight" .. i]
      local extra = right and right:IsShown() and right:GetText() or ""
      lines[#lines + 1] = (left and left:GetText() or "") .. (extra ~= "" and " | " .. extra or "")
    end
  end
  local text = table.concat(lines, "\n")
  if text == "" or (RETRIEVING_ITEM_INFO and text:find(RETRIEVING_ITEM_INFO, 1, true)) then return nil end
  return text
end

-- Everything a buyer can see or a deposit depends on, or nil while the client is still loading.
local function readVersion(id, version)
  local reads, key = {}, {}
  for i, level in ipairs(LEVELS) do
    local link = itemString(id, version, level)
    local name, full, quality, itemLevel, minLevel, _, _, _, _, _, sellPrice = getInfo(link)
    local text = name and tooltipText(link)
    if not text then return nil end
    reads[i] = { name = name, quality = quality, itemLevel = itemLevel, actualLevel = (getLevel(link)), minLevel = minLevel,
      sellPrice = sellPrice, text = text }
    for _, field in ipairs({ "name", "quality", "itemLevel", "actualLevel", "minLevel", "sellPrice", "text" }) do
      key[#key + 1] = tostring(reads[i][field])
    end
    if i == 1 then version.link = full end
  end
  return reads, table.concat(key, "\1")
end

-- The client writes the link back. If origin fields were ignored or misread they would be
-- missing here, and identical tooltips would prove nothing. Compares context onward.
local function tail(link)
  local fields = split(link:match("(item:[^|]*)") or "", ":")
  if fields[13] == "0" then fields[13] = "" end -- No context.
  while fields[#fields] == "" do fields[#fields] = nil end
  return #fields > 12 and table.concat(fields, ":", 13) or ""
end

local function checkEcho(id, version)
  local sent, back = tail(itemString(id, version, LEVELS[1])), tail(version.link or "")
  if sent == back then origins.echoed = origins.echoed + 1; return end
  origins.altered = origins.altered + 1
  if #origins.alteredSamples < SAMPLES then origins.alteredSamples[#origins.alteredSamples + 1] = { id = id, sent = sent, back = back } end
end

-- Reads every version of one item in one frame. Returns "loading" or "different" to try again.
local function compareItem(id, final)
  local groups, order = {}, {}
  for _, text in ipairs(split(LedgerItemProbeRequests.versions[id], "|")) do
    local version = parseVersion(text)
    version.reads, version.key = readVersion(id, version)
    if not version.reads then return "loading" end
    if not groups[version.bonus] then groups[version.bonus] = {}; order[#order + 1] = version.bonus end
    table.insert(groups[version.bonus], version)
  end
  local different = {}
  for _, bonus in ipairs(order) do
    local group = groups[bonus]
    for i = 2, #group do
      if group[i].key ~= group[1].key then different[bonus] = true end
    end
  end
  if next(different) and not final then return "different" end

  for _, bonus in ipairs(order) do
    local group = groups[bonus]
    local first = group[1]
    for _, version in ipairs(group) do checkEcho(id, version) end
    if bonus ~= "" and not origins.bonuses[bonus] then
      origins.bonuses[bonus] = { id = id, name = first.reads[1].name, text = first.reads[1].text }
    end
    if #group > 1 then
      origins.groups = origins.groups + 1
      origins.versions = origins.versions + #group
      local versions = {}
      for i, version in ipairs(group) do versions[i] = version.text end
      if not different[bonus] then
        origins.same = origins.same + 1
        if #group > 2 and #origins.samples < SAMPLES then
          origins.samples[#origins.samples + 1] = { id = id, versions = versions, read = first.reads[1] }
          example = example or (first.link and group[2].link and first.link .. " " .. group[2].link)
        end
      else
        -- Distinct readings once each, and which reading every version got.
        local seen, readings, index = {}, {}, {}
        for i, version in ipairs(group) do
          if not seen[version.key] then
            readings[#readings + 1] = version.reads
            seen[version.key] = #readings
            if #origins.different >= TEXTS then for _, read in ipairs(version.reads) do read.text = nil end end
          end
          index[i] = seen[version.key]
        end
        origins.different[#origins.different + 1] = { id = id, bonus = bonus, versions = versions, reading = index, readings = readings }
      end
    end
  end
  -- Control: bonus lists are random suffixes, so these versions should not look the same.
  if #order > 1 then
    local distinct = false
    for i = 2, #order do distinct = distinct or groups[order[i]][1].key ~= groups[order[1]][1].key end
    origins[distinct and "suffixDifferent" or "suffixSame"] = origins[distinct and "suffixDifferent" or "suffixSame"] + 1
  end
end

local function finish()
  running = false
  frame:SetScript("OnUpdate", nil)
  local db = LedgerItemProbeDB
  db.results, db.missing, db.failed, db.origins = results, missing, failed, origins
  db.completedAt = time()
  db.build = { GetBuildInfo() }
  db.requestsGeneratedAt = LedgerItemProbeRequests.generatedAt
  say(string.format("%d of %d items read, %d without data.", total - #missing, total, #missing))
  say(string.format("Origins look identical in %d of %d groups, %d differ, %d items unread. Suffix control: %d differ, %d the same. Links kept: %d, altered: %d.",
    origins.same, origins.groups, #origins.different, #origins.unread, origins.suffixDifferent, origins.suffixSame, origins.echoed, origins.altered))
  if #origins.errors > 0 then say("first error: " .. origins.errors[1]) end
  if example then say("One item from two origins, click to compare: " .. example) end
  say("done. Type /reload to save.")
end

local function compareTick()
  if GetTime() < waitUntil then return end
  local started, count = clock(), 0
  -- Touch every item once first. Spell text loads late, and a line that is blank on every
  -- version would hide a difference.
  while warmed < #work and count < FRAME_ITEMS * 5 and clock() - started < FRAME_TIME do
    warmed = warmed + 1
    local id = work[warmed]
    pcall(function() tooltipText(itemString(id, parseVersion(split(LedgerItemProbeRequests.versions[id], "|")[1]), LEVELS[1])) end)
    count = count + 1
    if warmed == #work then waitUntil = GetTime() + QUIET end
  end
  if count > 0 then return end
  while #work > 0 and count < FRAME_ITEMS and clock() - started < FRAME_TIME do
    local id = table.remove(work)
    -- An error in one item must not lose the rest of the scan.
    local ok, problem = pcall(compareItem, id, attempt >= REREADS)
    if not ok and attempt >= REREADS and #origins.errors < SAMPLES then origins.errors[#origins.errors + 1] = tostring(problem) end
    if problem and attempt < REREADS then again[#again + 1] = id elseif problem then origins.unread[#origins.unread + 1] = id end
    count = count + 1
    origins.items = origins.items + (problem and 0 or 1)
    if not problem and origins.items % 500 == 0 then say(string.format("%d items compared.", origins.items)) end
  end
  if #work > 0 then return end
  if #again == 0 then return finish() end
  -- Text can load late, so a mismatch counts only if it survives every reread.
  attempt = attempt + 1
  work, again, warmed = again, {}, #again
  waitUntil = GetTime() + QUIET
  say(string.format("checking %d items again.", #work))
end

local function startCompare()
  missing = {}
  for id in pairs(wanted) do missing[#missing + 1] = id end
  table.sort(missing)
  origins = { items = 0, groups = 0, versions = 0, same = 0, suffixDifferent = 0, suffixSame = 0, echoed = 0, altered = 0,
    levels = LEVELS, reader = C_TooltipInfo and C_TooltipInfo.GetHyperlink and "C_TooltipInfo" or "GameTooltip",
    different = {}, unread = {}, samples = {}, alteredSamples = {}, bonuses = {}, errors = {} }
  work, again, attempt, warmed, waitUntil, example = {}, {}, 0, 0, 0, nil
  for id in pairs(LedgerItemProbeRequests.versions or {}) do
    if wanted[id] then origins.unread[#origins.unread + 1] = id else work[#work + 1] = id end
  end
  table.sort(work, function(a, b) return a > b end)
  say(string.format("comparing versions of %d items.", #work))
  frame:SetScript("OnUpdate", compareTick)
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
  if #queue == 0 and (pending == 0 or GetTime() - lastEvent > QUIET) then
    if pending == 0 or pass >= PASSES then return startCompare() end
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
    if b == false then failed[a] = true elseif record(a) and pending > 0 and pending % 250 == 0 then
      say(string.format("%d items left.", pending))
    end
  end
end)

SLASH_LEDGERPROBE1 = "/ledgerprobe"
SlashCmdList.LEDGERPROBE = function()
  if running then return say("already running.") end
  if InCombatLockdown and InCombatLockdown() then return say("leave combat first.") end
  local ids = LedgerItemProbeRequests and LedgerItemProbeRequests.ids
  if type(ids) ~= "table" or #ids == 0 then return say("Requests.lua has no item IDs.") end
  wanted, keep, queue, results, failed, pending, total, pass = {}, {}, {}, {}, {}, 0, 0, 0
  local function want(id)
    if not wanted[id] then wanted[id] = true; queue[#queue + 1] = id; pending = pending + 1; total = total + 1 end
  end
  for _, id in ipairs(ids) do keep[id] = true; want(id) end
  for id in pairs(LedgerItemProbeRequests.versions or {}) do want(id) end
  running, lastEvent = true, GetTime()
  say(string.format("reading %d items from the game client.", total))
  frame:SetScript("OnUpdate", tick)
end
