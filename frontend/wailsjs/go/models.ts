export namespace core {
	
	export class ActivityEntry {
	    at: string;
	    kind: string;
	    text: string;
	
	    static createFrom(source: any = {}) {
	        return new ActivityEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.at = source["at"];
	        this.kind = source["kind"];
	        this.text = source["text"];
	    }
	}
	export class AgentContinuation {
	    runID: string;
	    instruction: string;
	    productText: string;
	    references: string[];
	    answers: Record<string, string>;
	
	    static createFrom(source: any = {}) {
	        return new AgentContinuation(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.runID = source["runID"];
	        this.instruction = source["instruction"];
	        this.productText = source["productText"];
	        this.references = source["references"];
	        this.answers = source["answers"];
	    }
	}
	export class AgentEvent {
	    at: string;
	    text: string;
	    code?: string;
	
	    static createFrom(source: any = {}) {
	        return new AgentEvent(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.at = source["at"];
	        this.text = source["text"];
	        this.code = source["code"];
	    }
	}
	export class AgentInput {
	    productURL: string;
	    instruction: string;
	    productText: string;
	    references: string[];
	    projectID: string;
	    targetCount: number;
	    ratio: string;
	    size: string;
	    quality: string;
	    llmConnectionID: string;
	    imageConnectionID: string;
	    imageModel: string;
	    skillIDs: string[];
	    autoMode?: boolean;
	    category?: string;
	
	    static createFrom(source: any = {}) {
	        return new AgentInput(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.productURL = source["productURL"];
	        this.instruction = source["instruction"];
	        this.productText = source["productText"];
	        this.references = source["references"];
	        this.projectID = source["projectID"];
	        this.targetCount = source["targetCount"];
	        this.ratio = source["ratio"];
	        this.size = source["size"];
	        this.quality = source["quality"];
	        this.llmConnectionID = source["llmConnectionID"];
	        this.imageConnectionID = source["imageConnectionID"];
	        this.imageModel = source["imageModel"];
	        this.skillIDs = source["skillIDs"];
	        this.autoMode = source["autoMode"];
	        this.category = source["category"];
	    }
	}
	export class SuiteItem {
	    id: string;
	    purpose: string;
	    scene: string;
	    prompt: string;
	    references: string[];
	    size: string;
	    quality: string;
	    sample?: boolean;
	    sampleArea?: string;
	    useSample?: boolean;
	    useSamples?: string[];
	    noProduct?: boolean;
	    request?: number;
	    presentation?: string;
	
	    static createFrom(source: any = {}) {
	        return new SuiteItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.purpose = source["purpose"];
	        this.scene = source["scene"];
	        this.prompt = source["prompt"];
	        this.references = source["references"];
	        this.size = source["size"];
	        this.quality = source["quality"];
	        this.sample = source["sample"];
	        this.sampleArea = source["sampleArea"];
	        this.useSample = source["useSample"];
	        this.useSamples = source["useSamples"];
	        this.noProduct = source["noProduct"];
	        this.request = source["request"];
	        this.presentation = source["presentation"];
	    }
	}
	export class SuitePlan {
	    revision: number;
	    createdAt: string;
	    locked: string[];
	    editable: string[];
	    notes: string;
	    items: SuiteItem[];
	    cuffEmbroidery?: boolean;
	    keepPerson?: boolean;
	    requests?: string[];
	
	    static createFrom(source: any = {}) {
	        return new SuitePlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.revision = source["revision"];
	        this.createdAt = source["createdAt"];
	        this.locked = source["locked"];
	        this.editable = source["editable"];
	        this.notes = source["notes"];
	        this.items = this.convertValues(source["items"], SuiteItem);
	        this.cuffEmbroidery = source["cuffEmbroidery"];
	        this.keepPerson = source["keepPerson"];
	        this.requests = source["requests"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class AgentQuestion {
	    id: string;
	    label: string;
	    required: boolean;
	    answer: string;
	    answeredBy?: string;
	    basis?: string;
	    reason?: string;
	
	    static createFrom(source: any = {}) {
	        return new AgentQuestion(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.label = source["label"];
	        this.required = source["required"];
	        this.answer = source["answer"];
	        this.answeredBy = source["answeredBy"];
	        this.basis = source["basis"];
	        this.reason = source["reason"];
	    }
	}
	export class ProductInfo {
	    imageSources: Record<string, string>;
	    sourceURL: string;
	    title: string;
	    description: string;
	    facts: string;
	    error: string;
	    imageNote?: string;
	    referenceIDs: string[];
	
	    static createFrom(source: any = {}) {
	        return new ProductInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.imageSources = source["imageSources"];
	        this.sourceURL = source["sourceURL"];
	        this.title = source["title"];
	        this.description = source["description"];
	        this.facts = source["facts"];
	        this.error = source["error"];
	        this.imageNote = source["imageNote"];
	        this.referenceIDs = source["referenceIDs"];
	    }
	}
	export class ShopRule {
	    id: string;
	    name: string;
	    text: string;
	    enabled: boolean;
	    version: number;
	    updatedAt: string;
	    attachments: SkillAttachment[];
	
	    static createFrom(source: any = {}) {
	        return new ShopRule(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.text = source["text"];
	        this.enabled = source["enabled"];
	        this.version = source["version"];
	        this.updatedAt = source["updatedAt"];
	        this.attachments = this.convertValues(source["attachments"], SkillAttachment);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class SkillAttachment {
	    name: string;
	    path: string;
	
	    static createFrom(source: any = {}) {
	        return new SkillAttachment(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.path = source["path"];
	    }
	}
	export class SkillRecord {
	    id: string;
	    name: string;
	    description: string;
	    content: string;
	    version: number;
	    enabled: boolean;
	    source: string;
	    conflict?: boolean;
	    attachments: SkillAttachment[];
	    sealed?: boolean;
	    category?: string;
	
	    static createFrom(source: any = {}) {
	        return new SkillRecord(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.description = source["description"];
	        this.content = source["content"];
	        this.version = source["version"];
	        this.enabled = source["enabled"];
	        this.source = source["source"];
	        this.conflict = source["conflict"];
	        this.attachments = this.convertValues(source["attachments"], SkillAttachment);
	        this.sealed = source["sealed"];
	        this.category = source["category"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class RunProgress {
	    step: string;
	    stepStartedAt: string;
	    visited: string[];
	    productVia?: string;
	    productBrowserMS?: number;
	    imagesFound?: number;
	    imagesSaved?: number;
	    referencesSeen?: number;
	    planWritten?: number;
	    agentVersion?: string;
	    llmRequests?: number;
	    contextTokens?: number;
	    outputTokens?: number;
	    lineNote?: string;
	    productDone?: boolean;
	    replyThinking?: boolean;
	    replyActive?: boolean;
	    replyChars?: number;
	    replyLastAt?: string;
	
	    static createFrom(source: any = {}) {
	        return new RunProgress(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.step = source["step"];
	        this.stepStartedAt = source["stepStartedAt"];
	        this.visited = source["visited"];
	        this.productVia = source["productVia"];
	        this.productBrowserMS = source["productBrowserMS"];
	        this.imagesFound = source["imagesFound"];
	        this.imagesSaved = source["imagesSaved"];
	        this.referencesSeen = source["referencesSeen"];
	        this.planWritten = source["planWritten"];
	        this.agentVersion = source["agentVersion"];
	        this.llmRequests = source["llmRequests"];
	        this.contextTokens = source["contextTokens"];
	        this.outputTokens = source["outputTokens"];
	        this.lineNote = source["lineNote"];
	        this.productDone = source["productDone"];
	        this.replyThinking = source["replyThinking"];
	        this.replyActive = source["replyActive"];
	        this.replyChars = source["replyChars"];
	        this.replyLastAt = source["replyLastAt"];
	    }
	}
	export class AnswerHabit {
	    question: string;
	    answer: string;
	
	    static createFrom(source: any = {}) {
	        return new AnswerHabit(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.question = source["question"];
	        this.answer = source["answer"];
	    }
	}
	export class LLMCapabilities {
	    model: string;
	    text: boolean;
	    vision: boolean;
	    tools: boolean;
	    streaming: boolean;
	    checkedAt: string;
	    details: string[];
	
	    static createFrom(source: any = {}) {
	        return new LLMCapabilities(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.model = source["model"];
	        this.text = source["text"];
	        this.vision = source["vision"];
	        this.tools = source["tools"];
	        this.streaming = source["streaming"];
	        this.checkedAt = source["checkedAt"];
	        this.details = source["details"];
	    }
	}
	export class Connection {
	    managed?: string;
	    maxOutputTokens?: number;
	    kind: string;
	    mode?: string;
	    authMode?: string;
	    capabilities?: LLMCapabilities;
	    id: string;
	    name: string;
	    baseURL: string;
	    model: string;
	    protocol: string;
	    credential?: string;
	    hasKey: boolean;
	    resolution?: string;
	    perSecond?: number;
	
	    static createFrom(source: any = {}) {
	        return new Connection(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.managed = source["managed"];
	        this.maxOutputTokens = source["maxOutputTokens"];
	        this.kind = source["kind"];
	        this.mode = source["mode"];
	        this.authMode = source["authMode"];
	        this.capabilities = this.convertValues(source["capabilities"], LLMCapabilities);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.baseURL = source["baseURL"];
	        this.model = source["model"];
	        this.protocol = source["protocol"];
	        this.credential = source["credential"];
	        this.hasKey = source["hasKey"];
	        this.resolution = source["resolution"];
	        this.perSecond = source["perSecond"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class AgentRun {
	    autoGeneration: boolean;
	    authorizedCount: number;
	    imageConnection: Connection;
	    submissionID: string;
	    attemptStartRevision: number;
	    analysisSucceeded: boolean;
	    cancelRequested: boolean;
	    analysisStartedAt: string;
	    instructions: string[];
	    language?: string;
	    id: string;
	    createdAt: string;
	    updatedAt: string;
	    status: string;
	    stage: string;
	    stageCode?: string;
	    error: string;
	    llmReconnects?: number;
	    autoContinues?: number;
	    answerHabits?: AnswerHabit[];
	    crops?: string[];
	    llmReconnectError?: string;
	    waitedMS?: number;
	    progress?: RunProgress;
	    activity?: ActivityEntry[];
	    stopReason?: string;
	    input: AgentInput;
	    llmConnection: Connection;
	    skills: SkillRecord[];
	    shopRules?: ShopRule[];
	    product: ProductInfo;
	    questions: AgentQuestion[];
	    plans: SuitePlan[];
	    events: AgentEvent[];
	    batchID: string;
	    submittedRevision: number;
	
	    static createFrom(source: any = {}) {
	        return new AgentRun(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.autoGeneration = source["autoGeneration"];
	        this.authorizedCount = source["authorizedCount"];
	        this.imageConnection = this.convertValues(source["imageConnection"], Connection);
	        this.submissionID = source["submissionID"];
	        this.attemptStartRevision = source["attemptStartRevision"];
	        this.analysisSucceeded = source["analysisSucceeded"];
	        this.cancelRequested = source["cancelRequested"];
	        this.analysisStartedAt = source["analysisStartedAt"];
	        this.instructions = source["instructions"];
	        this.language = source["language"];
	        this.id = source["id"];
	        this.createdAt = source["createdAt"];
	        this.updatedAt = source["updatedAt"];
	        this.status = source["status"];
	        this.stage = source["stage"];
	        this.stageCode = source["stageCode"];
	        this.error = source["error"];
	        this.llmReconnects = source["llmReconnects"];
	        this.autoContinues = source["autoContinues"];
	        this.answerHabits = this.convertValues(source["answerHabits"], AnswerHabit);
	        this.crops = source["crops"];
	        this.llmReconnectError = source["llmReconnectError"];
	        this.waitedMS = source["waitedMS"];
	        this.progress = this.convertValues(source["progress"], RunProgress);
	        this.activity = this.convertValues(source["activity"], ActivityEntry);
	        this.stopReason = source["stopReason"];
	        this.input = this.convertValues(source["input"], AgentInput);
	        this.llmConnection = this.convertValues(source["llmConnection"], Connection);
	        this.skills = this.convertValues(source["skills"], SkillRecord);
	        this.shopRules = this.convertValues(source["shopRules"], ShopRule);
	        this.product = this.convertValues(source["product"], ProductInfo);
	        this.questions = this.convertValues(source["questions"], AgentQuestion);
	        this.plans = this.convertValues(source["plans"], SuitePlan);
	        this.events = this.convertValues(source["events"], AgentEvent);
	        this.batchID = source["batchID"];
	        this.submittedRevision = source["submittedRevision"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class AgentPage {
	    items: AgentRun[];
	    total: number;
	
	    static createFrom(source: any = {}) {
	        return new AgentPage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], AgentRun);
	        this.total = source["total"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class AgentRuntimeInfo {
	    available: boolean;
	    version: string;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new AgentRuntimeInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.available = source["available"];
	        this.version = source["version"];
	        this.message = source["message"];
	    }
	}
	
	export class Asset {
	    id: string;
	    name: string;
	    path: string;
	    thumbnail: string;
	    kind: string;
	    taskID: string;
	    projectID: string;
	    createdAt: string;
	    width: number;
	    height: number;
	    hidden: boolean;
	    origin?: string;
	
	    static createFrom(source: any = {}) {
	        return new Asset(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.path = source["path"];
	        this.thumbnail = source["thumbnail"];
	        this.kind = source["kind"];
	        this.taskID = source["taskID"];
	        this.projectID = source["projectID"];
	        this.createdAt = source["createdAt"];
	        this.width = source["width"];
	        this.height = source["height"];
	        this.hidden = source["hidden"];
	        this.origin = source["origin"];
	    }
	}
	export class AssetPage {
	    items: Asset[];
	    total: number;
	
	    static createFrom(source: any = {}) {
	        return new AssetPage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], Asset);
	        this.total = source["total"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class AssistCall {
	    id: string;
	    name: string;
	    input: Record<string, any>;
	
	    static createFrom(source: any = {}) {
	        return new AssistCall(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.input = source["input"];
	    }
	}
	export class AssistChat {
	    id: string;
	    canvasID: string;
	    title: string;
	    count: number;
	    createdAt: string;
	    updatedAt: string;
	    items: string;
	
	    static createFrom(source: any = {}) {
	        return new AssistChat(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.canvasID = source["canvasID"];
	        this.title = source["title"];
	        this.count = source["count"];
	        this.createdAt = source["createdAt"];
	        this.updatedAt = source["updatedAt"];
	        this.items = source["items"];
	    }
	}
	export class AssistChatSummary {
	    id: string;
	    canvasID: string;
	    title: string;
	    count: number;
	    createdAt: string;
	    updatedAt: string;
	
	    static createFrom(source: any = {}) {
	        return new AssistChatSummary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.canvasID = source["canvasID"];
	        this.title = source["title"];
	        this.count = source["count"];
	        this.createdAt = source["createdAt"];
	        this.updatedAt = source["updatedAt"];
	    }
	}
	export class AssistLine {
	    id: string;
	    name: string;
	    model: string;
	
	    static createFrom(source: any = {}) {
	        return new AssistLine(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.model = source["model"];
	    }
	}
	export class AssistPrefs {
	    lineID: string;
	    voice: string;
	    speak: boolean;
	    consent: boolean;
	
	    static createFrom(source: any = {}) {
	        return new AssistPrefs(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.lineID = source["lineID"];
	        this.voice = source["voice"];
	        this.speak = source["speak"];
	        this.consent = source["consent"];
	    }
	}
	export class AssistReply {
	    blocks: any[];
	    text: string;
	    calls: AssistCall[];
	    stopReason: string;
	    inputTokens: number;
	    outputTokens: number;
	
	    static createFrom(source: any = {}) {
	        return new AssistReply(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.blocks = source["blocks"];
	        this.text = source["text"];
	        this.calls = this.convertValues(source["calls"], AssistCall);
	        this.stopReason = source["stopReason"];
	        this.inputTokens = source["inputTokens"];
	        this.outputTokens = source["outputTokens"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class AssistSettings {
	    available: boolean;
	    blocked: string;
	    hosted?: boolean;
	    lines: AssistLine[];
	    lineID: string;
	    speech: string;
	    voice: string;
	    speak: boolean;
	    consent: boolean;
	    sees: boolean;
	
	    static createFrom(source: any = {}) {
	        return new AssistSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.available = source["available"];
	        this.blocked = source["blocked"];
	        this.hosted = source["hosted"];
	        this.lines = this.convertValues(source["lines"], AssistLine);
	        this.lineID = source["lineID"];
	        this.speech = source["speech"];
	        this.voice = source["voice"];
	        this.speak = source["speak"];
	        this.consent = source["consent"];
	        this.sees = source["sees"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class AssistSound {
	    wav: string;
	    seconds: number;
	
	    static createFrom(source: any = {}) {
	        return new AssistSound(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.wav = source["wav"];
	        this.seconds = source["seconds"];
	    }
	}
	export class AssistToolResult {
	    id: string;
	    content: string;
	    image?: string;
	
	    static createFrom(source: any = {}) {
	        return new AssistToolResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.content = source["content"];
	        this.image = source["image"];
	    }
	}
	export class AssistTurn {
	    role: string;
	    text?: string;
	    blocks?: any[];
	    results?: AssistToolResult[];
	
	    static createFrom(source: any = {}) {
	        return new AssistTurn(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.role = source["role"];
	        this.text = source["text"];
	        this.blocks = source["blocks"];
	        this.results = this.convertValues(source["results"], AssistToolResult);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class AssistStepInput {
	    requestID: string;
	    canvasID: string;
	    turns: AssistTurn[];
	    observation: string;
	
	    static createFrom(source: any = {}) {
	        return new AssistStepInput(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.canvasID = source["canvasID"];
	        this.turns = this.convertValues(source["turns"], AssistTurn);
	        this.observation = source["observation"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class CanvasSlot {
	    x: number;
	    y: number;
	    w: number;
	    h: number;
	
	    static createFrom(source: any = {}) {
	        return new CanvasSlot(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.x = source["x"];
	        this.y = source["y"];
	        this.w = source["w"];
	        this.h = source["h"];
	    }
	}
	export class CanvasGeneration {
	    id: string;
	    prompt: string;
	    count: number;
	    ratio: string;
	    references?: string[];
	    slots: CanvasSlot[];
	    placed?: string[];
	
	    static createFrom(source: any = {}) {
	        return new CanvasGeneration(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.prompt = source["prompt"];
	        this.count = source["count"];
	        this.ratio = source["ratio"];
	        this.references = source["references"];
	        this.slots = this.convertValues(source["slots"], CanvasSlot);
	        this.placed = source["placed"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class CanvasLink {
	    id: string;
	    from: string;
	    to: string;
	    role: string;
	
	    static createFrom(source: any = {}) {
	        return new CanvasLink(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.from = source["from"];
	        this.to = source["to"];
	        this.role = source["role"];
	    }
	}
	export class CanvasCard {
	    id: string;
	    kind: string;
	    x: number;
	    y: number;
	    w: number;
	    h: number;
	    assetID?: string;
	    text?: string;
	    look?: string;
	    splitAt?: string;
	    splitJob?: string;
	    pace?: string;
	    shotCount?: number;
	    shotGot?: number;
	    scriptID?: string;
	    order?: number;
	    narration?: string;
	    visual?: string;
	    seconds?: number;
	    check?: boolean;
	    candidates?: string[];
	    chosen?: string;
	    requests?: string[];
	    missed?: number;
	    clips?: string[];
	    chosenClip?: string;
	    clipRequests?: string[];
	    title?: string;
	    transition?: string;
	    subtitles?: string;
	    musicID?: string;
	    musicName?: string;
	    musicVolume?: number;
	    films?: string[];
	    chosenFilm?: string;
	    prompt?: string;
	    count?: number;
	    ratio?: string;
	    voice?: string;
	    audios?: string[];
	    chosenAudio?: string;
	    audioRequests?: string[];
	
	    static createFrom(source: any = {}) {
	        return new CanvasCard(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.kind = source["kind"];
	        this.x = source["x"];
	        this.y = source["y"];
	        this.w = source["w"];
	        this.h = source["h"];
	        this.assetID = source["assetID"];
	        this.text = source["text"];
	        this.look = source["look"];
	        this.splitAt = source["splitAt"];
	        this.splitJob = source["splitJob"];
	        this.pace = source["pace"];
	        this.shotCount = source["shotCount"];
	        this.shotGot = source["shotGot"];
	        this.scriptID = source["scriptID"];
	        this.order = source["order"];
	        this.narration = source["narration"];
	        this.visual = source["visual"];
	        this.seconds = source["seconds"];
	        this.check = source["check"];
	        this.candidates = source["candidates"];
	        this.chosen = source["chosen"];
	        this.requests = source["requests"];
	        this.missed = source["missed"];
	        this.clips = source["clips"];
	        this.chosenClip = source["chosenClip"];
	        this.clipRequests = source["clipRequests"];
	        this.title = source["title"];
	        this.transition = source["transition"];
	        this.subtitles = source["subtitles"];
	        this.musicID = source["musicID"];
	        this.musicName = source["musicName"];
	        this.musicVolume = source["musicVolume"];
	        this.films = source["films"];
	        this.chosenFilm = source["chosenFilm"];
	        this.prompt = source["prompt"];
	        this.count = source["count"];
	        this.ratio = source["ratio"];
	        this.voice = source["voice"];
	        this.audios = source["audios"];
	        this.chosenAudio = source["chosenAudio"];
	        this.audioRequests = source["audioRequests"];
	    }
	}
	export class CanvasViewport {
	    x: number;
	    y: number;
	    k: number;
	
	    static createFrom(source: any = {}) {
	        return new CanvasViewport(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.x = source["x"];
	        this.y = source["y"];
	        this.k = source["k"];
	    }
	}
	export class Canvas {
	    id: string;
	    name: string;
	    projectID: string;
	    ratio: string;
	    viewport: CanvasViewport;
	    cards: CanvasCard[];
	    links: CanvasLink[];
	    imageConnectionID?: string;
	    imageModel?: string;
	    videoConnectionID?: string;
	    videoModel?: string;
	    videoResolution?: string;
	    voice?: string;
	    generations?: CanvasGeneration[];
	    revision: number;
	    createdAt: string;
	    updatedAt: string;
	
	    static createFrom(source: any = {}) {
	        return new Canvas(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.projectID = source["projectID"];
	        this.ratio = source["ratio"];
	        this.viewport = this.convertValues(source["viewport"], CanvasViewport);
	        this.cards = this.convertValues(source["cards"], CanvasCard);
	        this.links = this.convertValues(source["links"], CanvasLink);
	        this.imageConnectionID = source["imageConnectionID"];
	        this.imageModel = source["imageModel"];
	        this.videoConnectionID = source["videoConnectionID"];
	        this.videoModel = source["videoModel"];
	        this.videoResolution = source["videoResolution"];
	        this.voice = source["voice"];
	        this.generations = this.convertValues(source["generations"], CanvasGeneration);
	        this.revision = source["revision"];
	        this.createdAt = source["createdAt"];
	        this.updatedAt = source["updatedAt"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class CanvasImageInput {
	    count: number;
	    ratio: string;
	    references: string[];
	
	    static createFrom(source: any = {}) {
	        return new CanvasImageInput(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.count = source["count"];
	        this.ratio = source["ratio"];
	        this.references = source["references"];
	    }
	}
	export class CanvasImageLine {
	    ready: boolean;
	    connectionID: string;
	    connectionName: string;
	    model: string;
	    size: string;
	    fromSettings: boolean;
	
	    static createFrom(source: any = {}) {
	        return new CanvasImageLine(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.ready = source["ready"];
	        this.connectionID = source["connectionID"];
	        this.connectionName = source["connectionName"];
	        this.model = source["model"];
	        this.size = source["size"];
	        this.fromSettings = source["fromSettings"];
	    }
	}
	export class SuiteEstimate {
	    images: number;
	    medianMS?: number;
	    durationSamples?: number;
	    llmTokens?: number;
	    llmRuns?: number;
	    costPerImage?: number;
	    cost?: number;
	    costUnit?: string;
	    costSamples?: number;
	
	    static createFrom(source: any = {}) {
	        return new SuiteEstimate(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.images = source["images"];
	        this.medianMS = source["medianMS"];
	        this.durationSamples = source["durationSamples"];
	        this.llmTokens = source["llmTokens"];
	        this.llmRuns = source["llmRuns"];
	        this.costPerImage = source["costPerImage"];
	        this.cost = source["cost"];
	        this.costUnit = source["costUnit"];
	        this.costSamples = source["costSamples"];
	    }
	}
	export class CanvasImagePlan {
	    line: CanvasImageLine;
	    size: string;
	    images: number;
	    references: number;
	    estimate: SuiteEstimate;
	    blocked?: string;
	
	    static createFrom(source: any = {}) {
	        return new CanvasImagePlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.line = this.convertValues(source["line"], CanvasImageLine);
	        this.size = source["size"];
	        this.images = source["images"];
	        this.references = source["references"];
	        this.estimate = this.convertValues(source["estimate"], SuiteEstimate);
	        this.blocked = source["blocked"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class CanvasModels {
	    llm: boolean;
	    image: boolean;
	    video: boolean;
	
	    static createFrom(source: any = {}) {
	        return new CanvasModels(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.llm = source["llm"];
	        this.image = source["image"];
	        this.video = source["video"];
	    }
	}
	export class ScriptProgress {
	    images: ProgressCount;
	    clips: ProgressCount;
	
	    static createFrom(source: any = {}) {
	        return new ScriptProgress(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.images = this.convertValues(source["images"], ProgressCount);
	        this.clips = this.convertValues(source["clips"], ProgressCount);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class FilmsProgress {
	    done: number;
	    total: number;
	    fraction: number;
	
	    static createFrom(source: any = {}) {
	        return new FilmsProgress(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.done = source["done"];
	        this.total = source["total"];
	        this.fraction = source["fraction"];
	    }
	}
	export class ProgressCount {
	    done: number;
	    total: number;
	
	    static createFrom(source: any = {}) {
	        return new ProgressCount(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.done = source["done"];
	        this.total = source["total"];
	    }
	}
	export class CanvasProgress {
	    state: string;
	    round?: string;
	    images: ProgressCount;
	    clips: ProgressCount;
	    films: FilmsProgress;
	    scripts?: Record<string, ScriptProgress>;
	
	    static createFrom(source: any = {}) {
	        return new CanvasProgress(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.state = source["state"];
	        this.round = source["round"];
	        this.images = this.convertValues(source["images"], ProgressCount);
	        this.clips = this.convertValues(source["clips"], ProgressCount);
	        this.films = this.convertValues(source["films"], FilmsProgress);
	        this.scripts = this.convertValues(source["scripts"], ScriptProgress, true);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class SplitShot {
	    narration: string;
	    visual: string;
	    seconds: number;
	    check?: boolean;
	
	    static createFrom(source: any = {}) {
	        return new SplitShot(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.narration = source["narration"];
	        this.visual = source["visual"];
	        this.seconds = source["seconds"];
	        this.check = source["check"];
	    }
	}
	export class CanvasSplit {
	    id: string;
	    canvasID: string;
	    cardID: string;
	    state: string;
	    startedAt: string;
	    finishedAt?: string;
	    splitAt: string;
	    wanted?: number;
	    pace?: string;
	    look?: string;
	    shots?: SplitShot[];
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new CanvasSplit(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.canvasID = source["canvasID"];
	        this.cardID = source["cardID"];
	        this.state = source["state"];
	        this.startedAt = source["startedAt"];
	        this.finishedAt = source["finishedAt"];
	        this.splitAt = source["splitAt"];
	        this.wanted = source["wanted"];
	        this.pace = source["pace"];
	        this.look = source["look"];
	        this.shots = this.convertValues(source["shots"], SplitShot);
	        this.error = source["error"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class CanvasSummary {
	    id: string;
	    name: string;
	    projectID: string;
	    ratio: string;
	    cardCount: number;
	    coverAssetID: string;
	    revision: number;
	    createdAt: string;
	    updatedAt: string;
	
	    static createFrom(source: any = {}) {
	        return new CanvasSummary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.projectID = source["projectID"];
	        this.ratio = source["ratio"];
	        this.cardCount = source["cardCount"];
	        this.coverAssetID = source["coverAssetID"];
	        this.revision = source["revision"];
	        this.createdAt = source["createdAt"];
	        this.updatedAt = source["updatedAt"];
	    }
	}
	export class CanvasVideoLine {
	    ready: boolean;
	    hosted: boolean;
	    connectionID: string;
	    connectionName: string;
	    model: string;
	    resolution: string;
	    voice: string;
	    perSecond: number;
	    priced: boolean;
	    fromSettings: boolean;
	
	    static createFrom(source: any = {}) {
	        return new CanvasVideoLine(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.ready = source["ready"];
	        this.hosted = source["hosted"];
	        this.connectionID = source["connectionID"];
	        this.connectionName = source["connectionName"];
	        this.model = source["model"];
	        this.resolution = source["resolution"];
	        this.voice = source["voice"];
	        this.perSecond = source["perSecond"];
	        this.priced = source["priced"];
	        this.fromSettings = source["fromSettings"];
	    }
	}
	
	export class CardAudioLine {
	    id: string;
	    name: string;
	    model: string;
	    managed: string;
	
	    static createFrom(source: any = {}) {
	        return new CardAudioLine(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.model = source["model"];
	        this.managed = source["managed"];
	    }
	}
	export class CardAudioPlan {
	    line: CardAudioLine;
	    characters: number;
	    billed: number;
	    voice: string;
	    blocked: string;
	    token: string;
	    repeat: boolean;
	
	    static createFrom(source: any = {}) {
	        return new CardAudioPlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.line = this.convertValues(source["line"], CardAudioLine);
	        this.characters = source["characters"];
	        this.billed = source["billed"];
	        this.voice = source["voice"];
	        this.blocked = source["blocked"];
	        this.token = source["token"];
	        this.repeat = source["repeat"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class CardAudioState {
	    requestID: string;
	    state: string;
	    audioID?: string;
	    seconds?: number;
	    error?: string;
	    startedAt?: string;
	
	    static createFrom(source: any = {}) {
	        return new CardAudioState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.state = source["state"];
	        this.audioID = source["audioID"];
	        this.seconds = source["seconds"];
	        this.error = source["error"];
	        this.startedAt = source["startedAt"];
	    }
	}
	export class CardClipPlan {
	    line: CanvasVideoLine;
	    seconds: number;
	    ratio: string;
	    refs: string[];
	    texts: number;
	    estimateYuan: number;
	    priced: boolean;
	    resends: number;
	    trial: boolean;
	    trialLeft: number;
	    blocked: string;
	    token: string;
	    repeat: boolean;
	
	    static createFrom(source: any = {}) {
	        return new CardClipPlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.line = this.convertValues(source["line"], CanvasVideoLine);
	        this.seconds = source["seconds"];
	        this.ratio = source["ratio"];
	        this.refs = source["refs"];
	        this.texts = source["texts"];
	        this.estimateYuan = source["estimateYuan"];
	        this.priced = source["priced"];
	        this.resends = source["resends"];
	        this.trial = source["trial"];
	        this.trialLeft = source["trialLeft"];
	        this.blocked = source["blocked"];
	        this.token = source["token"];
	        this.repeat = source["repeat"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class CardImageRef {
	    cardID: string;
	    assetID: string;
	
	    static createFrom(source: any = {}) {
	        return new CardImageRef(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.cardID = source["cardID"];
	        this.assetID = source["assetID"];
	    }
	}
	export class CardImagePlan {
	    line: CanvasImageLine;
	    size: string;
	    images: number;
	    references: CardImageRef[];
	    texts: string[];
	    estimate: SuiteEstimate;
	    blocked?: string;
	    repeat: boolean;
	
	    static createFrom(source: any = {}) {
	        return new CardImagePlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.line = this.convertValues(source["line"], CanvasImageLine);
	        this.size = source["size"];
	        this.images = source["images"];
	        this.references = this.convertValues(source["references"], CardImageRef);
	        this.texts = source["texts"];
	        this.estimate = this.convertValues(source["estimate"], SuiteEstimate);
	        this.blocked = source["blocked"];
	        this.repeat = source["repeat"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ClipPlanItem {
	    cardID: string;
	    order: number;
	    seconds: number;
	    refs: number;
	    cut: number;
	
	    static createFrom(source: any = {}) {
	        return new ClipPlanItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.cardID = source["cardID"];
	        this.order = source["order"];
	        this.seconds = source["seconds"];
	        this.refs = source["refs"];
	        this.cut = source["cut"];
	    }
	}
	export class ClipPlan {
	    line: CanvasVideoLine;
	    clips: number;
	    seconds: number;
	    estimateYuan: number;
	    priced: boolean;
	    items: ClipPlanItem[];
	    skipped: ClipPlanItem[];
	    resends: number;
	    cutShots: number;
	    token: string;
	
	    static createFrom(source: any = {}) {
	        return new ClipPlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.line = this.convertValues(source["line"], CanvasVideoLine);
	        this.clips = source["clips"];
	        this.seconds = source["seconds"];
	        this.estimateYuan = source["estimateYuan"];
	        this.priced = source["priced"];
	        this.items = this.convertValues(source["items"], ClipPlanItem);
	        this.skipped = this.convertValues(source["skipped"], ClipPlanItem);
	        this.resends = source["resends"];
	        this.cutShots = source["cutShots"];
	        this.token = source["token"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ClipPromptDetail {
	    requestID: string;
	    status: string;
	    prompt: string;
	    negativePrompt: string;
	    connection: string;
	    model: string;
	    reused: boolean;
	    version: string;
	    legacy: boolean;
	
	    static createFrom(source: any = {}) {
	        return new ClipPromptDetail(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.status = source["status"];
	        this.prompt = source["prompt"];
	        this.negativePrompt = source["negativePrompt"];
	        this.connection = source["connection"];
	        this.model = source["model"];
	        this.reused = source["reused"];
	        this.version = source["version"];
	        this.legacy = source["legacy"];
	    }
	}
	export class ClipRequest {
	    cardID: string;
	    requestID: string;
	
	    static createFrom(source: any = {}) {
	        return new ClipRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.cardID = source["cardID"];
	        this.requestID = source["requestID"];
	    }
	}
	export class ClipState {
	    requestID: string;
	    state: string;
	    stage?: string;
	    startedAt?: string;
	    clipID?: string;
	    clipIDs?: string[];
	    watching: boolean;
	    seconds?: number;
	    resends: number;
	    error?: string;
	    lastUnknown?: string;
	    problem?: string;
	    estimateYuan?: number;
	
	    static createFrom(source: any = {}) {
	        return new ClipState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.state = source["state"];
	        this.stage = source["stage"];
	        this.startedAt = source["startedAt"];
	        this.clipID = source["clipID"];
	        this.clipIDs = source["clipIDs"];
	        this.watching = source["watching"];
	        this.seconds = source["seconds"];
	        this.resends = source["resends"];
	        this.error = source["error"];
	        this.lastUnknown = source["lastUnknown"];
	        this.problem = source["problem"];
	        this.estimateYuan = source["estimateYuan"];
	    }
	}
	export class ClipSubmitted {
	    cardID: string;
	    requestID: string;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new ClipSubmitted(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.cardID = source["cardID"];
	        this.requestID = source["requestID"];
	        this.error = source["error"];
	    }
	}
	export class ComponentStatus {
	    present: boolean;
	    offer: boolean;
	    from?: string;
	    size?: number;
	    stage?: string;
	    downloaded?: number;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new ComponentStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.present = source["present"];
	        this.offer = source["offer"];
	        this.from = source["from"];
	        this.size = source["size"];
	        this.stage = source["stage"];
	        this.downloaded = source["downloaded"];
	        this.error = source["error"];
	    }
	}
	export class Concept {
	    id: string;
	    name: string;
	    en: string;
	    group: string;
	    look: string;
	
	    static createFrom(source: any = {}) {
	        return new Concept(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.en = source["en"];
	        this.group = source["group"];
	        this.look = source["look"];
	    }
	}
	export class ConceptChoice {
	    form: string;
	    stance: string;
	    strength: number;
	
	    static createFrom(source: any = {}) {
	        return new ConceptChoice(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.form = source["form"];
	        this.stance = source["stance"];
	        this.strength = source["strength"];
	    }
	}
	export class ConceptInput {
	    prompt: string;
	    form: string;
	    stances: string[];
	    strength: number;
	    hasReferences: boolean;
	
	    static createFrom(source: any = {}) {
	        return new ConceptInput(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.prompt = source["prompt"];
	        this.form = source["form"];
	        this.stances = source["stances"];
	        this.strength = source["strength"];
	        this.hasReferences = source["hasReferences"];
	    }
	}
	export class ConceptPick {
	    name: string;
	    form: string;
	    stance: string;
	
	    static createFrom(source: any = {}) {
	        return new ConceptPick(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.form = source["form"];
	        this.stance = source["stance"];
	    }
	}
	export class ConceptLibrary {
	    forms: Concept[];
	    stances: Concept[];
	    picks: ConceptPick[];
	
	    static createFrom(source: any = {}) {
	        return new ConceptLibrary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.forms = this.convertValues(source["forms"], Concept);
	        this.stances = this.convertValues(source["stances"], Concept);
	        this.picks = this.convertValues(source["picks"], ConceptPick);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ConceptResult {
	    prompts: string[];
	    labels: string[];
	    usedLLM: boolean;
	
	    static createFrom(source: any = {}) {
	        return new ConceptResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.prompts = source["prompts"];
	        this.labels = source["labels"];
	        this.usedLLM = source["usedLLM"];
	    }
	}
	
	export class ConnectionInput {
	    maxOutputTokens: number;
	    kind: string;
	    mode: string;
	    authMode: string;
	    id: string;
	    name: string;
	    baseURL: string;
	    model: string;
	    key: string;
	    clearKey: boolean;
	    protocol?: string;
	    testRequestID?: string;
	    resolution?: string;
	    perSecond?: number;
	
	    static createFrom(source: any = {}) {
	        return new ConnectionInput(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.maxOutputTokens = source["maxOutputTokens"];
	        this.kind = source["kind"];
	        this.mode = source["mode"];
	        this.authMode = source["authMode"];
	        this.id = source["id"];
	        this.name = source["name"];
	        this.baseURL = source["baseURL"];
	        this.model = source["model"];
	        this.key = source["key"];
	        this.clearKey = source["clearKey"];
	        this.protocol = source["protocol"];
	        this.testRequestID = source["testRequestID"];
	        this.resolution = source["resolution"];
	        this.perSecond = source["perSecond"];
	    }
	}
	export class DayCount {
	    day: string;
	    counts: Record<string, number>;
	
	    static createFrom(source: any = {}) {
	        return new DayCount(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.day = source["day"];
	        this.counts = source["counts"];
	    }
	}
	export class DeveloperModeState {
	    on: boolean;
	
	    static createFrom(source: any = {}) {
	        return new DeveloperModeState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.on = source["on"];
	    }
	}
	export class DraftResult {
	    text: string;
	    trimmed: boolean;
	
	    static createFrom(source: any = {}) {
	        return new DraftResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.text = source["text"];
	        this.trimmed = source["trimmed"];
	    }
	}
	export class FeedbackImage {
	    slot: number;
	    planItemID: string;
	    purpose: string;
	    taskID: string;
	    version: number;
	    versions: number;
	    current: boolean;
	    status: string;
	    error?: string;
	    assetIDs: string[];
	    refineInstruction?: string;
	    sample?: boolean;
	    sampleArea?: string;
	
	    static createFrom(source: any = {}) {
	        return new FeedbackImage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.slot = source["slot"];
	        this.planItemID = source["planItemID"];
	        this.purpose = source["purpose"];
	        this.taskID = source["taskID"];
	        this.version = source["version"];
	        this.versions = source["versions"];
	        this.current = source["current"];
	        this.status = source["status"];
	        this.error = source["error"];
	        this.assetIDs = source["assetIDs"];
	        this.refineInstruction = source["refineInstruction"];
	        this.sample = source["sample"];
	        this.sampleArea = source["sampleArea"];
	    }
	}
	export class FeedbackItem {
	    planItemID?: string;
	    taskID?: string;
	    verdict: string;
	    problems?: string[];
	    note?: string;
	
	    static createFrom(source: any = {}) {
	        return new FeedbackItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.planItemID = source["planItemID"];
	        this.taskID = source["taskID"];
	        this.verdict = source["verdict"];
	        this.problems = source["problems"];
	        this.note = source["note"];
	    }
	}
	export class FeedbackPackageFile {
	    name: string;
	    bytes: number;
	
	    static createFrom(source: any = {}) {
	        return new FeedbackPackageFile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.bytes = source["bytes"];
	    }
	}
	export class FeedbackPackagePreview {
	    files: FeedbackPackageFile[];
	    bytes: number;
	    generatedImages: number;
	    referenceImages: number;
	    uploads: number;
	
	    static createFrom(source: any = {}) {
	        return new FeedbackPackagePreview(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.files = this.convertValues(source["files"], FeedbackPackageFile);
	        this.bytes = source["bytes"];
	        this.generatedImages = source["generatedImages"];
	        this.referenceImages = source["referenceImages"];
	        this.uploads = source["uploads"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class FilmPlan {
	    ffmpeg: boolean;
	    shots: number;
	    withClip: number;
	    missing: number[];
	    seconds: number;
	    musicMissing: boolean;
	
	    static createFrom(source: any = {}) {
	        return new FilmPlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.ffmpeg = source["ffmpeg"];
	        this.shots = source["shots"];
	        this.withClip = source["withClip"];
	        this.missing = source["missing"];
	        this.seconds = source["seconds"];
	        this.musicMissing = source["musicMissing"];
	    }
	}
	export class FilmState {
	    id: string;
	    state: string;
	    progress: number;
	    stage?: string;
	    position: number;
	    error?: string;
	    seconds?: number;
	    bytes?: number;
	    width?: number;
	    height?: number;
	    shots: number;
	    captions: number;
	    title?: string;
	    fade: boolean;
	    subtitles: boolean;
	    music?: string;
	    cardID: string;
	    createdAt: string;
	
	    static createFrom(source: any = {}) {
	        return new FilmState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.state = source["state"];
	        this.progress = source["progress"];
	        this.stage = source["stage"];
	        this.position = source["position"];
	        this.error = source["error"];
	        this.seconds = source["seconds"];
	        this.bytes = source["bytes"];
	        this.width = source["width"];
	        this.height = source["height"];
	        this.shots = source["shots"];
	        this.captions = source["captions"];
	        this.title = source["title"];
	        this.fade = source["fade"];
	        this.subtitles = source["subtitles"];
	        this.music = source["music"];
	        this.cardID = source["cardID"];
	        this.createdAt = source["createdAt"];
	    }
	}
	
	export class GatewayCall {
	    taskID: string;
	    at: string;
	    connectionID: string;
	    name: string;
	    source: string;
	    sourceLabel: string;
	    model: string;
	    result: string;
	    downloadFailed: boolean;
	    failReason?: string;
	    httpStatus: number;
	    generationMS: number;
	    downloadMS: number;
	    requestID: string;
	    routedFromName?: string;
	    autoRetry: boolean;
	
	    static createFrom(source: any = {}) {
	        return new GatewayCall(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.taskID = source["taskID"];
	        this.at = source["at"];
	        this.connectionID = source["connectionID"];
	        this.name = source["name"];
	        this.source = source["source"];
	        this.sourceLabel = source["sourceLabel"];
	        this.model = source["model"];
	        this.result = source["result"];
	        this.downloadFailed = source["downloadFailed"];
	        this.failReason = source["failReason"];
	        this.httpStatus = source["httpStatus"];
	        this.generationMS = source["generationMS"];
	        this.downloadMS = source["downloadMS"];
	        this.requestID = source["requestID"];
	        this.routedFromName = source["routedFromName"];
	        this.autoRetry = source["autoRetry"];
	    }
	}
	export class GatewayHealth {
	    connectionID: string;
	    name: string;
	    model: string;
	    state: string;
	    reason: string;
	    checkedAt?: string;
	    probeMS: number;
	    modelsOK: boolean;
	    modelCount: number;
	    medianMS: number;
	    recentTimeouts: number;
	    inFlight: number;
	    checking: boolean;
	
	    static createFrom(source: any = {}) {
	        return new GatewayHealth(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.connectionID = source["connectionID"];
	        this.name = source["name"];
	        this.model = source["model"];
	        this.state = source["state"];
	        this.reason = source["reason"];
	        this.checkedAt = source["checkedAt"];
	        this.probeMS = source["probeMS"];
	        this.modelsOK = source["modelsOK"];
	        this.modelCount = source["modelCount"];
	        this.medianMS = source["medianMS"];
	        this.recentTimeouts = source["recentTimeouts"];
	        this.inFlight = source["inFlight"];
	        this.checking = source["checking"];
	    }
	}
	export class GatewayStat {
	    connectionID: string;
	    name: string;
	    role: string;
	    backupOrder: number;
	    deleted: boolean;
	    state: string;
	    checkedAt?: string;
	    probeMS: number;
	    requests: number;
	    succeeded: number;
	    unknown: number;
	    failed: number;
	    running: number;
	    medianMS: number;
	    p90MS: number;
	    medianDownloadMS: number;
	    routedIn: number;
	    routedOut: number;
	    autoRegenerated: number;
	
	    static createFrom(source: any = {}) {
	        return new GatewayStat(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.connectionID = source["connectionID"];
	        this.name = source["name"];
	        this.role = source["role"];
	        this.backupOrder = source["backupOrder"];
	        this.deleted = source["deleted"];
	        this.state = source["state"];
	        this.checkedAt = source["checkedAt"];
	        this.probeMS = source["probeMS"];
	        this.requests = source["requests"];
	        this.succeeded = source["succeeded"];
	        this.unknown = source["unknown"];
	        this.failed = source["failed"];
	        this.running = source["running"];
	        this.medianMS = source["medianMS"];
	        this.p90MS = source["p90MS"];
	        this.medianDownloadMS = source["medianDownloadMS"];
	        this.routedIn = source["routedIn"];
	        this.routedOut = source["routedOut"];
	        this.autoRegenerated = source["autoRegenerated"];
	    }
	}
	export class GatewayMonitorResult {
	    total: number;
	    succeeded: number;
	    unknown: number;
	    failed: number;
	    failedAuth: number;
	    failedBalance: number;
	    running: number;
	    rerouted: number;
	    autoRegenerated: number;
	    gateways: GatewayStat[];
	    days: DayCount[];
	    calls: GatewayCall[];
	    callTotal: number;
	
	    static createFrom(source: any = {}) {
	        return new GatewayMonitorResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.total = source["total"];
	        this.succeeded = source["succeeded"];
	        this.unknown = source["unknown"];
	        this.failed = source["failed"];
	        this.failedAuth = source["failedAuth"];
	        this.failedBalance = source["failedBalance"];
	        this.running = source["running"];
	        this.rerouted = source["rerouted"];
	        this.autoRegenerated = source["autoRegenerated"];
	        this.gateways = this.convertValues(source["gateways"], GatewayStat);
	        this.days = this.convertValues(source["days"], DayCount);
	        this.calls = this.convertValues(source["calls"], GatewayCall);
	        this.callTotal = source["callTotal"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class GatewaySettings {
	    primaryID: string;
	    backupIDs: string[];
	    autoReroute: boolean;
	
	    static createFrom(source: any = {}) {
	        return new GatewaySettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.primaryID = source["primaryID"];
	        this.backupIDs = source["backupIDs"];
	        this.autoReroute = source["autoReroute"];
	    }
	}
	
	export class MoodChoice {
	    weather: string;
	    time: string;
	    distance: string;
	    expectation: string;
	
	    static createFrom(source: any = {}) {
	        return new MoodChoice(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.weather = source["weather"];
	        this.time = source["time"];
	        this.distance = source["distance"];
	        this.expectation = source["expectation"];
	    }
	}
	export class GenerateInput {
	    requestID: string;
	    connectionID: string;
	    model: string;
	    prompts: string[];
	    count: number;
	    references: string[];
	    size: string;
	    quality: string;
	    projectID: string;
	    conceptLabels?: string[];
	    mood?: MoodChoice;
	    concept?: ConceptChoice;
	    compare?: boolean;
	
	    static createFrom(source: any = {}) {
	        return new GenerateInput(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.connectionID = source["connectionID"];
	        this.model = source["model"];
	        this.prompts = source["prompts"];
	        this.count = source["count"];
	        this.references = source["references"];
	        this.size = source["size"];
	        this.quality = source["quality"];
	        this.projectID = source["projectID"];
	        this.conceptLabels = source["conceptLabels"];
	        this.mood = this.convertValues(source["mood"], MoodChoice);
	        this.concept = this.convertValues(source["concept"], ConceptChoice);
	        this.compare = source["compare"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class GenerationDiagnostic {
	    stage: string;
	    startedAt: string;
	    requestURL: string;
	    httpStatus: number;
	    contentType: string;
	    contentLength: number;
	    transferEncoding: string;
	    httpProtocol: string;
	    networkRoute: string;
	    upstreamRequestID: string;
	    upstreamJobID?: string;
	    elapsedMS: number;
	    bytesReceived: number;
	    networkError: string;
	    downloadStartedAt?: string;
	    downloadMS?: number;
	
	    static createFrom(source: any = {}) {
	        return new GenerationDiagnostic(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.stage = source["stage"];
	        this.startedAt = source["startedAt"];
	        this.requestURL = source["requestURL"];
	        this.httpStatus = source["httpStatus"];
	        this.contentType = source["contentType"];
	        this.contentLength = source["contentLength"];
	        this.transferEncoding = source["transferEncoding"];
	        this.httpProtocol = source["httpProtocol"];
	        this.networkRoute = source["networkRoute"];
	        this.upstreamRequestID = source["upstreamRequestID"];
	        this.upstreamJobID = source["upstreamJobID"];
	        this.elapsedMS = source["elapsedMS"];
	        this.bytesReceived = source["bytesReceived"];
	        this.networkError = source["networkError"];
	        this.downloadStartedAt = source["downloadStartedAt"];
	        this.downloadMS = source["downloadMS"];
	    }
	}
	export class ImageTiming {
	    medianMS?: number;
	    samples?: number;
	
	    static createFrom(source: any = {}) {
	        return new ImageTiming(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.medianMS = source["medianMS"];
	        this.samples = source["samples"];
	    }
	}
	export class LLMCall {
	    id: string;
	    at: string;
	    kind: string;
	    runID?: string;
	    connectionID: string;
	    connectionName: string;
	    model: string;
	    stage: string;
	    stream: boolean;
	    retry: boolean;
	    firstByteMS: number;
	    totalMS: number;
	    inputTokens: number;
	    outputTokens: number;
	    status: string;
	    httpStatus: number;
	    error?: string;
	    requestID?: string;
	
	    static createFrom(source: any = {}) {
	        return new LLMCall(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.at = source["at"];
	        this.kind = source["kind"];
	        this.runID = source["runID"];
	        this.connectionID = source["connectionID"];
	        this.connectionName = source["connectionName"];
	        this.model = source["model"];
	        this.stage = source["stage"];
	        this.stream = source["stream"];
	        this.retry = source["retry"];
	        this.firstByteMS = source["firstByteMS"];
	        this.totalMS = source["totalMS"];
	        this.inputTokens = source["inputTokens"];
	        this.outputTokens = source["outputTokens"];
	        this.status = source["status"];
	        this.httpStatus = source["httpStatus"];
	        this.error = source["error"];
	        this.requestID = source["requestID"];
	    }
	}
	
	export class LLMDrop {
	    at: string;
	    runID: string;
	    runName: string;
	    stage: string;
	    waitedMS: number;
	    reason: string;
	    detail: string;
	    outcome: string;
	    recovered: boolean;
	
	    static createFrom(source: any = {}) {
	        return new LLMDrop(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.at = source["at"];
	        this.runID = source["runID"];
	        this.runName = source["runName"];
	        this.stage = source["stage"];
	        this.waitedMS = source["waitedMS"];
	        this.reason = source["reason"];
	        this.detail = source["detail"];
	        this.outcome = source["outcome"];
	        this.recovered = source["recovered"];
	    }
	}
	export class LLMRunStat {
	    runID: string;
	    startedAt: string;
	    name: string;
	    connectionName: string;
	    requests: number;
	    inputTokens: number;
	    outputTokens: number;
	    dropped: number;
	    errors: number;
	    durationMS: number;
	    result: string;
	    resultTone: string;
	
	    static createFrom(source: any = {}) {
	        return new LLMRunStat(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.runID = source["runID"];
	        this.startedAt = source["startedAt"];
	        this.name = source["name"];
	        this.connectionName = source["connectionName"];
	        this.requests = source["requests"];
	        this.inputTokens = source["inputTokens"];
	        this.outputTokens = source["outputTokens"];
	        this.dropped = source["dropped"];
	        this.errors = source["errors"];
	        this.durationMS = source["durationMS"];
	        this.result = source["result"];
	        this.resultTone = source["resultTone"];
	    }
	}
	export class LLMProviderStat {
	    connectionID: string;
	    name: string;
	    model: string;
	    deleted: boolean;
	    capabilityOK: boolean;
	    requests: number;
	    analysisRuns: number;
	    tests: number;
	    completed: number;
	    dropped: number;
	    errors: number;
	    medianFirstMS: number;
	    medianTotalMS: number;
	    maxTotalMS: number;
	    inputTokens: number;
	    outputTokens: number;
	
	    static createFrom(source: any = {}) {
	        return new LLMProviderStat(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.connectionID = source["connectionID"];
	        this.name = source["name"];
	        this.model = source["model"];
	        this.deleted = source["deleted"];
	        this.capabilityOK = source["capabilityOK"];
	        this.requests = source["requests"];
	        this.analysisRuns = source["analysisRuns"];
	        this.tests = source["tests"];
	        this.completed = source["completed"];
	        this.dropped = source["dropped"];
	        this.errors = source["errors"];
	        this.medianFirstMS = source["medianFirstMS"];
	        this.medianTotalMS = source["medianTotalMS"];
	        this.maxTotalMS = source["maxTotalMS"];
	        this.inputTokens = source["inputTokens"];
	        this.outputTokens = source["outputTokens"];
	    }
	}
	export class LLMMonitorResult {
	    requests: number;
	    analysisRuns: number;
	    testRequests: number;
	    inputTokens: number;
	    outputTokens: number;
	    dropped: number;
	    recovered: number;
	    errors: number;
	    errorNote: string;
	    medianRunMS: number;
	    providers: LLMProviderStat[];
	    drops: LLMDrop[];
	    runs: LLMRunStat[];
	    calls: LLMCall[];
	    callTotal: number;
	    runNames: Record<string, string>;
	
	    static createFrom(source: any = {}) {
	        return new LLMMonitorResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requests = source["requests"];
	        this.analysisRuns = source["analysisRuns"];
	        this.testRequests = source["testRequests"];
	        this.inputTokens = source["inputTokens"];
	        this.outputTokens = source["outputTokens"];
	        this.dropped = source["dropped"];
	        this.recovered = source["recovered"];
	        this.errors = source["errors"];
	        this.errorNote = source["errorNote"];
	        this.medianRunMS = source["medianRunMS"];
	        this.providers = this.convertValues(source["providers"], LLMProviderStat);
	        this.drops = this.convertValues(source["drops"], LLMDrop);
	        this.runs = this.convertValues(source["runs"], LLMRunStat);
	        this.calls = this.convertValues(source["calls"], LLMCall);
	        this.callTotal = source["callTotal"];
	        this.runNames = source["runNames"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class LicenseStatus {
	    mode: string;
	    softwareID?: string;
	    customer?: string;
	    trialLimit: number;
	    trialUsed: number;
	    trialPending: number;
	    trialRemaining: number;
	    upstreamRemaining?: string;
	    hasVideoLine?: boolean;
	    videoTrialLimit: number;
	    videoTrialUsed: number;
	    videoTrialPending: number;
	    videoTrialRemaining: number;
	    videoUpstreamRemaining?: string;
	    activatedAt?: string;
	    message?: string;
	    expiresAt?: string;
	    daysLeft?: number;
	    activated?: boolean;
	    hosted?: boolean;
	    canImport?: boolean;
	
	    static createFrom(source: any = {}) {
	        return new LicenseStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mode = source["mode"];
	        this.softwareID = source["softwareID"];
	        this.customer = source["customer"];
	        this.trialLimit = source["trialLimit"];
	        this.trialUsed = source["trialUsed"];
	        this.trialPending = source["trialPending"];
	        this.trialRemaining = source["trialRemaining"];
	        this.upstreamRemaining = source["upstreamRemaining"];
	        this.hasVideoLine = source["hasVideoLine"];
	        this.videoTrialLimit = source["videoTrialLimit"];
	        this.videoTrialUsed = source["videoTrialUsed"];
	        this.videoTrialPending = source["videoTrialPending"];
	        this.videoTrialRemaining = source["videoTrialRemaining"];
	        this.videoUpstreamRemaining = source["videoUpstreamRemaining"];
	        this.activatedAt = source["activatedAt"];
	        this.message = source["message"];
	        this.expiresAt = source["expiresAt"];
	        this.daysLeft = source["daysLeft"];
	        this.activated = source["activated"];
	        this.hosted = source["hosted"];
	        this.canImport = source["canImport"];
	    }
	}
	export class LogEntry {
	    id: number;
	    time: string;
	    level: string;
	    source: string;
	    relatedID: string;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new LogEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.time = source["time"];
	        this.level = source["level"];
	        this.source = source["source"];
	        this.relatedID = source["relatedID"];
	        this.message = source["message"];
	    }
	}
	export class LogPage {
	    items: LogEntry[];
	    total: number;
	
	    static createFrom(source: any = {}) {
	        return new LogPage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], LogEntry);
	        this.total = source["total"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class MCPPendingRequest {
	    requestID: string;
	    rev: string;
	    createdAt: string;
	    resume: boolean;
	    retry: boolean;
	    mayChargeTwice: boolean;
	    prompts: string[];
	    countPerPrompt: number;
	    images: number;
	    serviceName: string;
	    model: string;
	    size: string;
	    quality: string;
	    referenceIDs: string[];
	    projectName: string;
	    secondsPerImage?: number;
	    cost?: number;
	    costUnit: string;
	    usedToday: number;
	    dailyLimit: number;
	
	    static createFrom(source: any = {}) {
	        return new MCPPendingRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.rev = source["rev"];
	        this.createdAt = source["createdAt"];
	        this.resume = source["resume"];
	        this.retry = source["retry"];
	        this.mayChargeTwice = source["mayChargeTwice"];
	        this.prompts = source["prompts"];
	        this.countPerPrompt = source["countPerPrompt"];
	        this.images = source["images"];
	        this.serviceName = source["serviceName"];
	        this.model = source["model"];
	        this.size = source["size"];
	        this.quality = source["quality"];
	        this.referenceIDs = source["referenceIDs"];
	        this.projectName = source["projectName"];
	        this.secondsPerImage = source["secondsPerImage"];
	        this.cost = source["cost"];
	        this.costUnit = source["costUnit"];
	        this.usedToday = source["usedToday"];
	        this.dailyLimit = source["dailyLimit"];
	    }
	}
	export class MCPSettings {
	    available: boolean;
	    enabled: boolean;
	    state: string;
	    error?: string;
	    port: number;
	    hasToken: boolean;
	    tokenRev: string;
	    folders: string[];
	    maxImagesPerRequest: number;
	    dailyLimit: number;
	    usedToday: number;
	    confirm: boolean;
	
	    static createFrom(source: any = {}) {
	        return new MCPSettings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.available = source["available"];
	        this.enabled = source["enabled"];
	        this.state = source["state"];
	        this.error = source["error"];
	        this.port = source["port"];
	        this.hasToken = source["hasToken"];
	        this.tokenRev = source["tokenRev"];
	        this.folders = source["folders"];
	        this.maxImagesPerRequest = source["maxImagesPerRequest"];
	        this.dailyLimit = source["dailyLimit"];
	        this.usedToday = source["usedToday"];
	        this.confirm = source["confirm"];
	    }
	}
	export class MonitorQuery {
	    days: number;
	    connectionID: string;
	    source: string;
	    result: string;
	    offset: number;
	    limit: number;
	
	    static createFrom(source: any = {}) {
	        return new MonitorQuery(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.days = source["days"];
	        this.connectionID = source["connectionID"];
	        this.source = source["source"];
	        this.result = source["result"];
	        this.offset = source["offset"];
	        this.limit = source["limit"];
	    }
	}
	
	export class MoodOption {
	    id: string;
	    name: string;
	    short: string;
	    phrase: string;
	
	    static createFrom(source: any = {}) {
	        return new MoodOption(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.short = source["short"];
	        this.phrase = source["phrase"];
	    }
	}
	export class MoodLibrary {
	    weather: MoodOption[];
	    time: MoodOption[];
	    distance: MoodOption[];
	    expectation: MoodOption[];
	    renderings: MoodOption[];
	    nudges: MoodOption[];
	    sentence: string;
	
	    static createFrom(source: any = {}) {
	        return new MoodLibrary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.weather = this.convertValues(source["weather"], MoodOption);
	        this.time = this.convertValues(source["time"], MoodOption);
	        this.distance = this.convertValues(source["distance"], MoodOption);
	        this.expectation = this.convertValues(source["expectation"], MoodOption);
	        this.renderings = this.convertValues(source["renderings"], MoodOption);
	        this.nudges = this.convertValues(source["nudges"], MoodOption);
	        this.sentence = source["sentence"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class MusicFile {
	    id: string;
	    name: string;
	    file: string;
	    bytes: number;
	    createdAt?: string;
	
	    static createFrom(source: any = {}) {
	        return new MusicFile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.file = source["file"];
	        this.bytes = source["bytes"];
	        this.createdAt = source["createdAt"];
	    }
	}
	export class NudgeInput {
	    requestID: string;
	    taskID: string;
	    assetID: string;
	    direction: string;
	
	    static createFrom(source: any = {}) {
	        return new NudgeInput(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.taskID = source["taskID"];
	        this.assetID = source["assetID"];
	        this.direction = source["direction"];
	    }
	}
	export class OnboardingState {
	    mode: string;
	    starts: number;
	    show: boolean;
	    pendingTips: string[];
	
	    static createFrom(source: any = {}) {
	        return new OnboardingState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mode = source["mode"];
	        this.starts = source["starts"];
	        this.show = source["show"];
	        this.pendingTips = source["pendingTips"];
	    }
	}
	export class Output {
	    url?: string;
	    b64_json?: string;
	
	    static createFrom(source: any = {}) {
	        return new Output(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.url = source["url"];
	        this.b64_json = source["b64_json"];
	    }
	}
	export class TaskPause {
	    at?: string;
	    reason?: string;
	    resumedAt?: string;
	    resumedBy?: string;
	
	    static createFrom(source: any = {}) {
	        return new TaskPause(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.at = source["at"];
	        this.reason = source["reason"];
	        this.resumedAt = source["resumedAt"];
	        this.resumedBy = source["resumedBy"];
	    }
	}
	export class Task {
	    concept?: string;
	    mood?: string;
	    moodChoice?: MoodChoice;
	    conceptChoice?: ConceptChoice;
	    rendering?: string;
	    basePrompt?: string;
	    nudgeOf?: string;
	    nudge?: string;
	    language?: string;
	    agentRunID?: string;
	    origin?: string;
	    scriptID?: string;
	    planItemID?: string;
	    canvasID?: string;
	    cardID?: string;
	    planToken?: string;
	    refinedFrom?: string;
	    refineInstruction?: string;
	    refineMode?: string;
	    refineUnjudged?: boolean;
	    routedFrom?: string;
	    routedFromName?: string;
	    routeReason?: string;
	    autoRetryOf?: string;
	    autoRetriedAs?: string;
	    trigger?: string;
	    pauses?: TaskPause[];
	    autoDownloads?: number;
	    downloadRetryAt?: string;
	    policyRetryOf?: string;
	    policyRetriedAs?: string;
	    policyStep?: number;
	    rewording?: boolean;
	    rewordFor?: string;
	    trial?: boolean;
	    sample?: boolean;
	    sampleItem?: string;
	    samplePending?: boolean;
	    sampleAssetID?: string;
	    sampleArea?: string;
	    sampleItems?: string[];
	    sampleAssetIDs?: string[];
	    sampleCheck?: string;
	    sampleProblems?: string;
	    sampleRedraws?: number;
	    previousAssetIDs?: string[];
	    id: string;
	    batchID: string;
	    createdAt: string;
	    updatedAt: string;
	    status: string;
	    error: string;
	    prompt: string;
	    model: string;
	    size: string;
	    quality: string;
	    references: string[];
	    projectID: string;
	    connection: Connection;
	    results?: Output[];
	    assetIDs: string[];
	    diagnostic?: GenerationDiagnostic;
	
	    static createFrom(source: any = {}) {
	        return new Task(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.concept = source["concept"];
	        this.mood = source["mood"];
	        this.moodChoice = this.convertValues(source["moodChoice"], MoodChoice);
	        this.conceptChoice = this.convertValues(source["conceptChoice"], ConceptChoice);
	        this.rendering = source["rendering"];
	        this.basePrompt = source["basePrompt"];
	        this.nudgeOf = source["nudgeOf"];
	        this.nudge = source["nudge"];
	        this.language = source["language"];
	        this.agentRunID = source["agentRunID"];
	        this.origin = source["origin"];
	        this.scriptID = source["scriptID"];
	        this.planItemID = source["planItemID"];
	        this.canvasID = source["canvasID"];
	        this.cardID = source["cardID"];
	        this.planToken = source["planToken"];
	        this.refinedFrom = source["refinedFrom"];
	        this.refineInstruction = source["refineInstruction"];
	        this.refineMode = source["refineMode"];
	        this.refineUnjudged = source["refineUnjudged"];
	        this.routedFrom = source["routedFrom"];
	        this.routedFromName = source["routedFromName"];
	        this.routeReason = source["routeReason"];
	        this.autoRetryOf = source["autoRetryOf"];
	        this.autoRetriedAs = source["autoRetriedAs"];
	        this.trigger = source["trigger"];
	        this.pauses = this.convertValues(source["pauses"], TaskPause);
	        this.autoDownloads = source["autoDownloads"];
	        this.downloadRetryAt = source["downloadRetryAt"];
	        this.policyRetryOf = source["policyRetryOf"];
	        this.policyRetriedAs = source["policyRetriedAs"];
	        this.policyStep = source["policyStep"];
	        this.rewording = source["rewording"];
	        this.rewordFor = source["rewordFor"];
	        this.trial = source["trial"];
	        this.sample = source["sample"];
	        this.sampleItem = source["sampleItem"];
	        this.samplePending = source["samplePending"];
	        this.sampleAssetID = source["sampleAssetID"];
	        this.sampleArea = source["sampleArea"];
	        this.sampleItems = source["sampleItems"];
	        this.sampleAssetIDs = source["sampleAssetIDs"];
	        this.sampleCheck = source["sampleCheck"];
	        this.sampleProblems = source["sampleProblems"];
	        this.sampleRedraws = source["sampleRedraws"];
	        this.previousAssetIDs = source["previousAssetIDs"];
	        this.id = source["id"];
	        this.batchID = source["batchID"];
	        this.createdAt = source["createdAt"];
	        this.updatedAt = source["updatedAt"];
	        this.status = source["status"];
	        this.error = source["error"];
	        this.prompt = source["prompt"];
	        this.model = source["model"];
	        this.size = source["size"];
	        this.quality = source["quality"];
	        this.references = source["references"];
	        this.projectID = source["projectID"];
	        this.connection = this.convertValues(source["connection"], Connection);
	        this.results = this.convertValues(source["results"], Output);
	        this.assetIDs = source["assetIDs"];
	        this.diagnostic = this.convertValues(source["diagnostic"], GenerationDiagnostic);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class Page {
	    items: Task[];
	    total: number;
	
	    static createFrom(source: any = {}) {
	        return new Page(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], Task);
	        this.total = source["total"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class Project {
	    id: string;
	    name: string;
	    createdAt: string;
	
	    static createFrom(source: any = {}) {
	        return new Project(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.createdAt = source["createdAt"];
	    }
	}
	export class RecentSession {
	    items: Task[];
	    total: number;
	    completed: number;
	    active: number;
	    imageCount: number;
	    downloadable: number;
	
	    static createFrom(source: any = {}) {
	        return new RecentSession(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], Task);
	        this.total = source["total"];
	        this.completed = source["completed"];
	        this.active = source["active"];
	        this.imageCount = source["imageCount"];
	        this.downloadable = source["downloadable"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class RefineInput {
	    requestID: string;
	    taskID: string;
	    assetID: string;
	    instruction: string;
	
	    static createFrom(source: any = {}) {
	        return new RefineInput(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.taskID = source["taskID"];
	        this.assetID = source["assetID"];
	        this.instruction = source["instruction"];
	    }
	}
	
	
	
	export class ShotImagePlan {
	    line: CanvasImageLine;
	    shots: number;
	    images: number;
	    cut: number;
	
	    static createFrom(source: any = {}) {
	        return new ShotImagePlan(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.line = this.convertValues(source["line"], CanvasImageLine);
	        this.shots = source["shots"];
	        this.images = source["images"];
	        this.cut = source["cut"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class ShotImageRequest {
	    cardID: string;
	    requestID: string;
	    replaces?: string;
	
	    static createFrom(source: any = {}) {
	        return new ShotImageRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.cardID = source["cardID"];
	        this.requestID = source["requestID"];
	        this.replaces = source["replaces"];
	    }
	}
	export class ShotImageState {
	    requestID: string;
	    state: string;
	    startedAt?: string;
	    assetIDs: string[];
	    failed: number;
	    error?: string;
	    paused?: string;
	    unknown?: number;
	    undownloaded?: number;
	    reason?: string;
	    resend?: string;
	
	    static createFrom(source: any = {}) {
	        return new ShotImageState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.requestID = source["requestID"];
	        this.state = source["state"];
	        this.startedAt = source["startedAt"];
	        this.assetIDs = source["assetIDs"];
	        this.failed = source["failed"];
	        this.error = source["error"];
	        this.paused = source["paused"];
	        this.unknown = source["unknown"];
	        this.undownloaded = source["undownloaded"];
	        this.reason = source["reason"];
	        this.resend = source["resend"];
	    }
	}
	export class ShotImageSubmitted {
	    cardID: string;
	    requestID: string;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new ShotImageSubmitted(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.cardID = source["cardID"];
	        this.requestID = source["requestID"];
	        this.error = source["error"];
	    }
	}
	
	
	export class SmartProgress {
	    runID: string;
	    state: string;
	    done: number;
	    total: number;
	    step?: string;
	
	    static createFrom(source: any = {}) {
	        return new SmartProgress(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.runID = source["runID"];
	        this.state = source["state"];
	        this.done = source["done"];
	        this.total = source["total"];
	        this.step = source["step"];
	    }
	}
	
	
	export class SuiteFeedback {
	    runID: string;
	    verdict: string;
	    problems: string[];
	    note: string;
	    items?: FeedbackItem[];
	    updatedAt: string;
	
	    static createFrom(source: any = {}) {
	        return new SuiteFeedback(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.runID = source["runID"];
	        this.verdict = source["verdict"];
	        this.problems = source["problems"];
	        this.note = source["note"];
	        this.items = this.convertValues(source["items"], FeedbackItem);
	        this.updatedAt = source["updatedAt"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class Summary {
	    tasks: number;
	    assets: number;
	    active: number;
	    dataDir: string;
	    version: string;
	
	    static createFrom(source: any = {}) {
	        return new Summary(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.tasks = source["tasks"];
	        this.assets = source["assets"];
	        this.active = source["active"];
	        this.dataDir = source["dataDir"];
	        this.version = source["version"];
	    }
	}
	
	
	export class Template {
	    id: string;
	    name: string;
	    prompt: string;
	    size: string;
	    quality: string;
	
	    static createFrom(source: any = {}) {
	        return new Template(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.prompt = source["prompt"];
	        this.size = source["size"];
	        this.quality = source["quality"];
	    }
	}
	export class TestResult {
	    auth: string;
	    models: string;
	    generation: string;
	    ids: string[];
	
	    static createFrom(source: any = {}) {
	        return new TestResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.auth = source["auth"];
	        this.models = source["models"];
	        this.generation = source["generation"];
	        this.ids = source["ids"];
	    }
	}
	export class UpdateStatus {
	    supported: boolean;
	    autoCheck: boolean;
	    current: string;
	    checkedAt?: string;
	    checking?: boolean;
	    available: boolean;
	    version?: string;
	    notes?: string;
	    notesLang?: string;
	    size?: number;
	    stage?: string;
	    installing?: boolean;
	    waiting?: string;
	    downloaded?: number;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new UpdateStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.supported = source["supported"];
	        this.autoCheck = source["autoCheck"];
	        this.current = source["current"];
	        this.checkedAt = source["checkedAt"];
	        this.checking = source["checking"];
	        this.available = source["available"];
	        this.version = source["version"];
	        this.notes = source["notes"];
	        this.notesLang = source["notesLang"];
	        this.size = source["size"];
	        this.stage = source["stage"];
	        this.installing = source["installing"];
	        this.waiting = source["waiting"];
	        this.downloaded = source["downloaded"];
	        this.error = source["error"];
	    }
	}

}

