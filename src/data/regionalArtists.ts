export interface RegionalArtistEntry {
  name: string;
  genre: string;
  lane: 'native' | 'national' | 'english';
  languageLabel: string;
  countryCodes?: string[];
  avatarUrl?: string | null;
}

export interface SubRegionOption {
  id: string;
  label: string;
  nativeLanguage: string;
  /** Regional states / ISO-3166-2 codes that map here */
  regionCodes?: string[];
  nativeArtists: RegionalArtistEntry[];
}

export interface CountryRegionConfig {
  countryCode: string;
  countryName: string;
  nationalLanguage: string;
  isEnglishPrimary: boolean;
  /** For countries with distinct state/regional languages (like India, Spain, Canada, Nigeria) */
  subRegions?: SubRegionOption[];
  defaultSubRegionId?: string;
  nationalArtists: RegionalArtistEntry[];
  englishArtists: RegionalArtistEntry[];
}

export const GLOBAL_ENGLISH_ARTISTS: RegionalArtistEntry[] = [
  { name: 'The Weeknd', genre: 'R&B / Synthwave', lane: 'english', languageLabel: 'English' },
  { name: 'Taylor Swift', genre: 'Pop / Synth-Pop', lane: 'english', languageLabel: 'English' },
  { name: 'Drake', genre: 'Hip-Hop / R&B', lane: 'english', languageLabel: 'English' },
  { name: 'Kendrick Lamar', genre: 'Hip-Hop', lane: 'english', languageLabel: 'English' },
  { name: 'Billie Eilish', genre: 'Alt Pop', lane: 'english', languageLabel: 'English' },
  { name: 'Tame Impala', genre: 'Psychedelic Indie', lane: 'english', languageLabel: 'English' },
  { name: 'SZA', genre: 'R&B / Soul', lane: 'english', languageLabel: 'English' },
  { name: 'Dua Lipa', genre: 'Dance Pop', lane: 'english', languageLabel: 'English' },
  { name: 'Travis Scott', genre: 'Hip-Hop / Trap', lane: 'english', languageLabel: 'English' },
  { name: 'Coldplay', genre: 'Alt Rock / Pop', lane: 'english', languageLabel: 'English' },
  { name: 'Daft Punk', genre: 'Electronic / House', lane: 'english', languageLabel: 'English' },
  { name: 'Arctic Monkeys', genre: 'Indie Rock', lane: 'english', languageLabel: 'English' },
  { name: 'Frank Ocean', genre: 'Neo-Soul / R&B', lane: 'english', languageLabel: 'English' },
  { name: 'Sabrina Carpenter', genre: 'Pop', lane: 'english', languageLabel: 'English' },
  { name: 'Post Malone', genre: 'Pop / Hip-Hop', lane: 'english', languageLabel: 'English' },
  { name: 'Lana Del Rey', genre: 'Dream Pop', lane: 'english', languageLabel: 'English' }
];

export const COUNTRY_REGION_CONFIGS: Record<string, CountryRegionConfig> = {
  IN: {
    countryCode: 'IN',
    countryName: 'India',
    nationalLanguage: 'Hindi',
    isEnglishPrimary: false,
    defaultSubRegionId: 'in-hi',
    subRegions: [
      {
        id: 'in-pb',
        label: 'Punjab & North (Punjabi)',
        nativeLanguage: 'Punjabi',
        regionCodes: ['PB', 'CH', 'HR', 'HP'],
        nativeArtists: [
          { name: 'Diljit Dosanjh', genre: 'Punjabi Pop / Bhangra', lane: 'native', languageLabel: 'Punjabi' },
          { name: 'Karan Aujla', genre: 'Punjabi Hip-Hop', lane: 'native', languageLabel: 'Punjabi' },
          { name: 'Sidhu Moose Wala', genre: 'Punjabi Rap', lane: 'native', languageLabel: 'Punjabi' },
          { name: 'AP Dhillon', genre: 'Punjabi Synth / Trap', lane: 'native', languageLabel: 'Punjabi' },
          { name: 'Shubh', genre: 'Punjabi Trap', lane: 'native', languageLabel: 'Punjabi' },
          { name: 'Guru Randhawa', genre: 'Punjabi Pop', lane: 'native', languageLabel: 'Punjabi' },
          { name: 'Talwiinder', genre: 'Alt Punjabi / Indie', lane: 'native', languageLabel: 'Punjabi' },
          { name: 'Satinder Sartaaj', genre: 'Sufi / Punjabi', lane: 'native', languageLabel: 'Punjabi' }
        ]
      },
      {
        id: 'in-ta',
        label: 'Tamil Nadu (Tamil)',
        nativeLanguage: 'Tamil',
        regionCodes: ['TN', 'PY'],
        nativeArtists: [
          { name: 'Anirudh Ravichander', genre: 'Kollywood / Electronic', lane: 'native', languageLabel: 'Tamil' },
          { name: 'A. R. Rahman', genre: 'Score / Tamil / Global', lane: 'native', languageLabel: 'Tamil' },
          { name: 'Yuvan Shankar Raja', genre: 'Tamil Soundtrack', lane: 'native', languageLabel: 'Tamil' },
          { name: 'Sid Sriram', genre: 'Soul / Tamil Carnatic', lane: 'native', languageLabel: 'Tamil' },
          { name: 'G. V. Prakash Kumar', genre: 'Tamil Film / Folk', lane: 'native', languageLabel: 'Tamil' },
          { name: 'Ilaiyaraaja', genre: 'Tamil Classics', lane: 'native', languageLabel: 'Tamil' },
          { name: 'Harris Jayaraj', genre: 'Tamil Melody', lane: 'native', languageLabel: 'Tamil' },
          { name: 'Santhosh Narayanan', genre: 'Tamil Indie / Score', lane: 'native', languageLabel: 'Tamil' }
        ]
      },
      {
        id: 'in-te',
        label: 'Telangana & AP (Telugu)',
        nativeLanguage: 'Telugu',
        regionCodes: ['TG', 'TS', 'AP'],
        nativeArtists: [
          { name: 'Thaman S', genre: 'Tollywood / Mass', lane: 'native', languageLabel: 'Telugu' },
          { name: 'Devi Sri Prasad', genre: 'Telugu Pop / Dance', lane: 'native', languageLabel: 'Telugu' },
          { name: 'Anirudh Ravichander', genre: 'Telugu / Pan-India', lane: 'native', languageLabel: 'Telugu' },
          { name: 'Sid Sriram', genre: 'Telugu Melody', lane: 'native', languageLabel: 'Telugu' },
          { name: 'M. M. Keeravaani', genre: 'Epic Score / Telugu', lane: 'native', languageLabel: 'Telugu' },
          { name: 'Anurag Kulkarni', genre: 'Telugu Film', lane: 'native', languageLabel: 'Telugu' },
          { name: 'Ram Miryala', genre: 'Telugu Indie / Folk', lane: 'native', languageLabel: 'Telugu' },
          { name: 'Hesham Abdul Wahab', genre: 'Telugu Melody', lane: 'native', languageLabel: 'Telugu' }
        ]
      },
      {
        id: 'in-mr',
        label: 'Maharashtra (Marathi)',
        nativeLanguage: 'Marathi',
        regionCodes: ['MH', 'GA'],
        nativeArtists: [
          { name: 'Ajay-Atul', genre: 'Marathi / Symphony', lane: 'native', languageLabel: 'Marathi' },
          { name: 'Shreya Ghoshal', genre: 'Marathi / Classical', lane: 'native', languageLabel: 'Marathi' },
          { name: 'Avadhoot Gupte', genre: 'Marathi Pop', lane: 'native', languageLabel: 'Marathi' },
          { name: 'Swapnil Bandodkar', genre: 'Marathi Romantic', lane: 'native', languageLabel: 'Marathi' },
          { name: 'Bela Shende', genre: 'Marathi / Classical', lane: 'native', languageLabel: 'Marathi' },
          { name: 'DIVINE', genre: 'Mumbai Gully Rap', lane: 'native', languageLabel: 'Marathi' },
          { name: 'Sanju Rathod', genre: 'Marathi Indie Pop', lane: 'native', languageLabel: 'Marathi' },
          { name: 'Vaishali Samant', genre: 'Marathi Dance', lane: 'native', languageLabel: 'Marathi' }
        ]
      },
      {
        id: 'in-ml',
        label: 'Kerala (Malayalam)',
        nativeLanguage: 'Malayalam',
        regionCodes: ['KL', 'LD'],
        nativeArtists: [
          { name: 'Sushin Shyam', genre: 'Malayalam Electronic', lane: 'native', languageLabel: 'Malayalam' },
          { name: 'K. S. Chithra', genre: 'Malayalam Classics', lane: 'native', languageLabel: 'Malayalam' },
          { name: 'Vineeth Sreenivasan', genre: 'Malayalam Melody', lane: 'native', languageLabel: 'Malayalam' },
          { name: 'Dabzee', genre: 'Malayalam Hip-Hop', lane: 'native', languageLabel: 'Malayalam' },
          { name: 'Jakes Bejoy', genre: 'Malayalam Score', lane: 'native', languageLabel: 'Malayalam' },
          { name: 'Job Kurian', genre: 'Malayalam Indie Folk', lane: 'native', languageLabel: 'Malayalam' },
          { name: 'K. J. Yesudas', genre: 'Malayalam Heritage', lane: 'native', languageLabel: 'Malayalam' },
          { name: 'Thaikkudam Bridge', genre: 'Malayalam Rock', lane: 'native', languageLabel: 'Malayalam' }
        ]
      },
      {
        id: 'in-kn',
        label: 'Karnataka (Kannada)',
        nativeLanguage: 'Kannada',
        regionCodes: ['KA'],
        nativeArtists: [
          { name: 'Sanjith Hegde', genre: 'Kannada Pop / Soul', lane: 'native', languageLabel: 'Kannada' },
          { name: 'Vijay Prakash', genre: 'Kannada Film', lane: 'native', languageLabel: 'Kannada' },
          { name: 'Sonu Nigam', genre: 'Kannada Melody', lane: 'native', languageLabel: 'Kannada' },
          { name: 'Raghu Dixit', genre: 'Kannada Folk Rock', lane: 'native', languageLabel: 'Kannada' },
          { name: 'Arjun Janya', genre: 'Sandalwood Hitmaker', lane: 'native', languageLabel: 'Kannada' },
          { name: 'Charan Raj', genre: 'Kannada Indie', lane: 'native', languageLabel: 'Kannada' },
          { name: 'B. Ajaneesh Loknath', genre: 'Kannada Score', lane: 'native', languageLabel: 'Kannada' },
          { name: 'Brodha V', genre: 'Bengaluru Hip-Hop', lane: 'native', languageLabel: 'Kannada' }
        ]
      },
      {
        id: 'in-bn',
        label: 'West Bengal (Bengali)',
        nativeLanguage: 'Bengali',
        regionCodes: ['WB', 'TR'],
        nativeArtists: [
          { name: 'Arijit Singh', genre: 'Bengali / Bollywood', lane: 'native', languageLabel: 'Bengali' },
          { name: 'Anupam Roy', genre: 'Bengali Indie / Rock', lane: 'native', languageLabel: 'Bengali' },
          { name: 'Shreya Ghoshal', genre: 'Bengali / Melody', lane: 'native', languageLabel: 'Bengali' },
          { name: 'Fossils', genre: 'Bengali Rock', lane: 'native', languageLabel: 'Bengali' },
          { name: 'Nachiketa Chakraborty', genre: 'Bengali Acoustic', lane: 'native', languageLabel: 'Bengali' },
          { name: 'Anjan Dutt', genre: 'Kolkata Folk / Alt', lane: 'native', languageLabel: 'Bengali' },
          { name: 'Monali Thakur', genre: 'Bengali Pop', lane: 'native', languageLabel: 'Bengali' },
          { name: 'Ishan Mitra', genre: 'Bengali Contemporary', lane: 'native', languageLabel: 'Bengali' }
        ]
      },
      {
        id: 'in-gu',
        label: 'Gujarat (Gujarati)',
        nativeLanguage: 'Gujarati',
        regionCodes: ['GJ', 'DD', 'DN'],
        nativeArtists: [
          { name: 'Jigardan Gadhavi', genre: 'Gujarati Folk / Pop', lane: 'native', languageLabel: 'Gujarati' },
          { name: 'Aditya Gadhvi', genre: 'Gujarati Folk', lane: 'native', languageLabel: 'Gujarati' },
          { name: 'Darshan Raval', genre: 'Indie Pop / Gujarati', lane: 'native', languageLabel: 'Gujarati' },
          { name: 'Sachin-Jigar', genre: 'Gujarati / Bollywood', lane: 'native', languageLabel: 'Gujarati' },
          { name: 'Kinjal Dave', genre: 'Gujarati Garba', lane: 'native', languageLabel: 'Gujarati' },
          { name: 'Kirtidan Gadhvi', genre: 'Gujarati Dayro', lane: 'native', languageLabel: 'Gujarati' },
          { name: 'Aishwarya Majmudar', genre: 'Gujarati Melody', lane: 'native', languageLabel: 'Gujarati' },
          { name: 'Osman Mir', genre: 'Gujarati Sufi', lane: 'native', languageLabel: 'Gujarati' }
        ]
      },
      {
        id: 'in-hi',
        label: 'Delhi / Hindi Heartland',
        nativeLanguage: 'Hindi',
        regionCodes: ['DL', 'UP', 'RJ', 'MP', 'BR', 'JH', 'UK', 'CG'],
        nativeArtists: [
          { name: 'Peter Cat Recording Co.', genre: 'Delhi Indie / Jazz', lane: 'native', languageLabel: 'Hindi / Indie' },
          { name: 'Anuv Jain', genre: 'Hindi Indie Acoustic', lane: 'native', languageLabel: 'Hindi Indie' },
          { name: 'Seedhe Maut', genre: 'Delhi Hip-Hop', lane: 'native', languageLabel: 'Hindi Rap' },
          { name: 'Prateek Kuhad', genre: 'Indie Folk / Hindi', lane: 'native', languageLabel: 'Hindi Indie' },
          { name: 'KR$NA', genre: 'Desi Hip-Hop', lane: 'native', languageLabel: 'Hindi Rap' },
          { name: 'Ritviz', genre: 'Electronic / Bass', lane: 'native', languageLabel: 'Hindi Electronic' },
          { name: 'The Local Train', genre: 'Hindi Indie Rock', lane: 'native', languageLabel: 'Hindi Rock' },
          { name: 'Mitraz', genre: 'Lo-Fi / Hindi Pop', lane: 'native', languageLabel: 'Hindi Pop' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Arijit Singh', genre: 'Bollywood / Romantic', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Pritam', genre: 'Bollywood Soundtrack', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Shreya Ghoshal', genre: 'Vocals / Classical', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Vishal-Shekhar', genre: 'Bollywood / Dance', lane: 'national', languageLabel: 'Hindi' },
      { name: 'A. R. Rahman', genre: 'Soundtrack / World', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Atif Aslam', genre: 'Soul / Pop', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Sonu Nigam', genre: 'Playback / Melody', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Badshah', genre: 'Indian Pop / Rap', lane: 'national', languageLabel: 'Hindi' },
      { name: 'King', genre: 'Indian Pop / R&B', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Sunidhi Chauhan', genre: 'Bollywood Dance / Soul', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Vishal Dadlani', genre: 'Rock / Bollywood', lane: 'national', languageLabel: 'Hindi' },
      { name: 'Jubin Nautiyal', genre: 'Acoustic / Bollywood', lane: 'national', languageLabel: 'Hindi' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  US: {
    countryCode: 'US',
    countryName: 'United States',
    nationalLanguage: 'English',
    isEnglishPrimary: true,
    defaultSubRegionId: 'us-general',
    subRegions: [
      {
        id: 'us-latin',
        label: 'Latin & Bilingual (US)',
        nativeLanguage: 'Spanish',
        regionCodes: ['TX', 'FL', 'AZ', 'NM', 'PR'],
        nativeArtists: [
          { name: 'Bad Bunny', genre: 'Reggaeton / Latin Trap', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Karol G', genre: 'Reggaeton / Pop', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Peso Pluma', genre: 'Música Mexicana', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Feid', genre: 'Urbano Latino', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Rauw Alejandro', genre: 'Latin R&B / Pop', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Fuerza Regida', genre: 'Regional Mexican', lane: 'native', languageLabel: 'Spanish' }
        ]
      },
      {
        id: 'us-general',
        label: 'US Regional & Underground',
        nativeLanguage: 'US Scene',
        nativeArtists: [
          { name: 'Morgan Wallen', genre: 'Country Pop', lane: 'native', languageLabel: 'Country / US' },
          { name: 'Playboi Carti', genre: 'Rage / Atlanta Trap', lane: 'native', languageLabel: 'US Trap' },
          { name: 'Zach Bryan', genre: 'Americana / Country', lane: 'native', languageLabel: 'Americana' },
          { name: 'Tyler, The Creator', genre: 'Alt Hip-Hop', lane: 'native', languageLabel: 'Alt Hip-Hop' },
          { name: 'Chappell Roan', genre: 'Synth Pop', lane: 'native', languageLabel: 'US Pop' },
          { name: 'Future', genre: 'Atlanta Hip-Hop', lane: 'native', languageLabel: 'US Rap' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Taylor Swift', genre: 'Pop', lane: 'national', languageLabel: 'English' },
      { name: 'Kendrick Lamar', genre: 'Hip-Hop', lane: 'national', languageLabel: 'English' },
      { name: 'SZA', genre: 'R&B / Soul', lane: 'national', languageLabel: 'English' },
      { name: 'Travis Scott', genre: 'Hip-Hop / Trap', lane: 'national', languageLabel: 'English' },
      { name: 'Billie Eilish', genre: 'Alt Pop', lane: 'national', languageLabel: 'English' },
      { name: 'Sabrina Carpenter', genre: 'Pop', lane: 'national', languageLabel: 'English' },
      { name: 'Post Malone', genre: 'Pop / Country', lane: 'national', languageLabel: 'English' },
      { name: 'Frank Ocean', genre: 'Neo-Soul', lane: 'national', languageLabel: 'English' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  GB: {
    countryCode: 'GB',
    countryName: 'United Kingdom',
    nationalLanguage: 'British English',
    isEnglishPrimary: true,
    defaultSubRegionId: 'gb-uk',
    subRegions: [
      {
        id: 'gb-uk',
        label: 'UK Grime, Drill & Indie',
        nativeLanguage: 'UK Scene',
        nativeArtists: [
          { name: 'Central Cee', genre: 'UK Rap / Drill', lane: 'native', languageLabel: 'UK Rap' },
          { name: 'Dave', genre: 'UK Hip-Hop', lane: 'native', languageLabel: 'UK Rap' },
          { name: 'Fred again..', genre: 'UK House / Electronic', lane: 'native', languageLabel: 'UK Electronic' },
          { name: 'RAYE', genre: 'British Soul / Pop', lane: 'native', languageLabel: 'UK Pop' },
          { name: 'Arctic Monkeys', genre: 'British Indie Rock', lane: 'native', languageLabel: 'UK Indie' },
          { name: 'Stormzy', genre: 'Grime / Hip-Hop', lane: 'native', languageLabel: 'UK Grime' },
          { name: 'Charli xcx', genre: 'Hyperpop / Club', lane: 'native', languageLabel: 'UK Pop' },
          { name: 'PinkPantheress', genre: 'UK Garage / Alt', lane: 'native', languageLabel: 'UK Garage' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Dua Lipa', genre: 'Dance Pop', lane: 'national', languageLabel: 'British' },
      { name: 'Coldplay', genre: 'Alt Rock', lane: 'national', languageLabel: 'British' },
      { name: 'Harry Styles', genre: 'Pop Rock', lane: 'national', languageLabel: 'British' },
      { name: 'Adele', genre: 'Soul / Pop', lane: 'national', languageLabel: 'British' },
      { name: 'Ed Sheeran', genre: 'Acoustic Pop', lane: 'national', languageLabel: 'British' },
      { name: 'Radiohead', genre: 'Art Rock', lane: 'national', languageLabel: 'British' },
      { name: 'Gorillaz', genre: 'Alt Electronic', lane: 'national', languageLabel: 'British' },
      { name: 'Little Simz', genre: 'UK Hip-Hop', lane: 'national', languageLabel: 'British' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  CA: {
    countryCode: 'CA',
    countryName: 'Canada',
    nationalLanguage: 'Canadian / French',
    isEnglishPrimary: false,
    defaultSubRegionId: 'ca-en',
    subRegions: [
      {
        id: 'ca-qc',
        label: 'Québec (Français)',
        nativeLanguage: 'French',
        regionCodes: ['QC'],
        nativeArtists: [
          { name: 'Charlotte Cardin', genre: 'French Indie Pop', lane: 'native', languageLabel: 'French' },
          { name: 'Les Cowboys Fringants', genre: 'Québécois Folk Rock', lane: 'native', languageLabel: 'French' },
          { name: 'Cœur de Pirate', genre: 'Chanson / Indie', lane: 'native', languageLabel: 'French' },
          { name: 'Loud', genre: 'Québec Rap', lane: 'native', languageLabel: 'French' },
          { name: 'Stromae', genre: 'Francophone Electro', lane: 'native', languageLabel: 'French' },
          { name: 'Ariane Moffatt', genre: 'Electro-Pop', lane: 'native', languageLabel: 'French' }
        ]
      },
      {
        id: 'ca-en',
        label: 'Canada Scene',
        nativeLanguage: 'Canadian',
        nativeArtists: [
          { name: 'Kaytranada', genre: 'Montreal Electronic', lane: 'native', languageLabel: 'Canadian' },
          { name: 'PARTYNEXTDOOR', genre: 'Toronto R&B', lane: 'native', languageLabel: 'Canadian' },
          { name: 'Tate McRae', genre: 'Pop', lane: 'native', languageLabel: 'Canadian' },
          { name: 'Daniel Caesar', genre: 'Toronto R&B', lane: 'native', languageLabel: 'Canadian' },
          { name: 'Mac DeMarco', genre: 'Indie Rock', lane: 'native', languageLabel: 'Canadian' },
          { name: 'Men I Trust', genre: 'Dream Pop', lane: 'native', languageLabel: 'Canadian' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'The Weeknd', genre: 'R&B / Synthwave', lane: 'national', languageLabel: 'Canadian' },
      { name: 'Drake', genre: 'Hip-Hop / R&B', lane: 'national', languageLabel: 'Canadian' },
      { name: 'Justin Bieber', genre: 'Pop / R&B', lane: 'national', languageLabel: 'Canadian' },
      { name: 'Shawn Mendes', genre: 'Pop', lane: 'national', languageLabel: 'Canadian' },
      { name: 'Karan Aujla', genre: 'Indo-Canadian / Punjabi', lane: 'national', languageLabel: 'Punjabi / CA' },
      { name: 'AP Dhillon', genre: 'Indo-Canadian / Synth', lane: 'national', languageLabel: 'Punjabi / CA' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  JP: {
    countryCode: 'JP',
    countryName: 'Japan',
    nationalLanguage: 'Japanese',
    isEnglishPrimary: false,
    defaultSubRegionId: 'jp-main',
    subRegions: [
      {
        id: 'jp-main',
        label: 'J-Pop / City Pop & Anime',
        nativeLanguage: 'Japanese',
        nativeArtists: [
          { name: 'YOASOBI', genre: 'J-Pop / Synth', lane: 'native', languageLabel: 'Japanese' },
          { name: 'Kenshi Yonezu', genre: 'J-Rock / Pop', lane: 'native', languageLabel: 'Japanese' },
          { name: 'Ado', genre: 'Utaite / J-Rock', lane: 'native', languageLabel: 'Japanese' },
          { name: 'Fujii Kaze', genre: 'J-Pop / R&B', lane: 'native', languageLabel: 'Japanese' },
          { name: 'Vaundy', genre: 'Alt J-Rock', lane: 'native', languageLabel: 'Japanese' },
          { name: 'Creepy Nuts', genre: 'Japanese Hip-Hop', lane: 'native', languageLabel: 'Japanese' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Official HIGE DANdism', genre: 'J-Pop / Piano Rock', lane: 'national', languageLabel: 'Japanese' },
      { name: 'Mrs. GREEN APPLE', genre: 'J-Pop / Rock', lane: 'national', languageLabel: 'Japanese' },
      { name: 'King Gnu', genre: 'Alt J-Rock', lane: 'national', languageLabel: 'Japanese' },
      { name: 'RADWIMPS', genre: 'Soundtrack / Rock', lane: 'national', languageLabel: 'Japanese' },
      { name: 'Tatsuro Yamashita', genre: 'City Pop', lane: 'national', languageLabel: 'Japanese' },
      { name: 'Nujabes', genre: 'Jazz Hop / Instrumental', lane: 'national', languageLabel: 'Japanese' },
      { name: 'Eve', genre: 'J-Rock / Anime', lane: 'national', languageLabel: 'Japanese' },
      { name: 'LiSA', genre: 'J-Rock / Anisong', lane: 'national', languageLabel: 'Japanese' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  KR: {
    countryCode: 'KR',
    countryName: 'South Korea',
    nationalLanguage: 'Korean',
    isEnglishPrimary: false,
    defaultSubRegionId: 'kr-main',
    subRegions: [
      {
        id: 'kr-main',
        label: 'K-Pop & Korean R&B',
        nativeLanguage: 'Korean',
        nativeArtists: [
          { name: 'NewJeans', genre: 'K-Pop / UK Garage', lane: 'native', languageLabel: 'Korean' },
          { name: 'IU', genre: 'K-Pop / Ballad', lane: 'native', languageLabel: 'Korean' },
          { name: 'BTS', genre: 'K-Pop / Hip-Hop', lane: 'native', languageLabel: 'Korean' },
          { name: 'BLACKPINK', genre: 'K-Pop / Electronic', lane: 'native', languageLabel: 'Korean' },
          { name: 'aespa', genre: 'K-Pop / Hyperpop', lane: 'native', languageLabel: 'Korean' },
          { name: 'DEAN', genre: 'K-R&B / Alt', lane: 'native', languageLabel: 'Korean' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Stray Kids', genre: 'K-Pop / Rap', lane: 'national', languageLabel: 'Korean' },
      { name: 'SEVENTEEN', genre: 'K-Pop', lane: 'national', languageLabel: 'Korean' },
      { name: 'Jung Kook', genre: 'Pop / K-Pop', lane: 'national', languageLabel: 'Korean' },
      { name: 'DAY6', genre: 'K-Rock', lane: 'national', languageLabel: 'Korean' },
      { name: 'Crush', genre: 'K-R&B / Soul', lane: 'national', languageLabel: 'Korean' },
      { name: 'wave to earth', genre: 'Korean Indie', lane: 'national', languageLabel: 'Korean' },
      { name: 'LE SSERAFIM', genre: 'K-Pop', lane: 'national', languageLabel: 'Korean' },
      { name: 'ZICO', genre: 'K-Hip-Hop', lane: 'national', languageLabel: 'Korean' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  BR: {
    countryCode: 'BR',
    countryName: 'Brazil',
    nationalLanguage: 'Portuguese',
    isEnglishPrimary: false,
    defaultSubRegionId: 'br-main',
    subRegions: [
      {
        id: 'br-main',
        label: 'Funk, Sertanejo & MPB',
        nativeLanguage: 'Portuguese',
        nativeArtists: [
          { name: 'Anitta', genre: 'Brazilian Pop / Funk', lane: 'native', languageLabel: 'Portuguese' },
          { name: 'Matuê', genre: 'Brazilian Trap', lane: 'native', languageLabel: 'Portuguese' },
          { name: 'MC Hariel', genre: 'Baile Funk', lane: 'native', languageLabel: 'Portuguese' },
          { name: 'Alok', genre: 'Brazilian Bass / EDM', lane: 'native', languageLabel: 'Portuguese' },
          { name: 'Henrique & Juliano', genre: 'Sertanejo', lane: 'native', languageLabel: 'Portuguese' },
          { name: 'Djavan', genre: 'MPB / Samba Soul', lane: 'native', languageLabel: 'Portuguese' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Seu Jorge', genre: 'MPB / Samba Rock', lane: 'national', languageLabel: 'Portuguese' },
      { name: 'Jorge & Mateus', genre: 'Sertanejo', lane: 'national', languageLabel: 'Portuguese' },
      { name: 'Luísa Sonza', genre: 'Brazilian Pop', lane: 'national', languageLabel: 'Portuguese' },
      { name: 'Ludmilla', genre: 'Pagode / Funk', lane: 'national', languageLabel: 'Portuguese' },
      { name: 'Marília Mendonça', genre: 'Sertanejo', lane: 'national', languageLabel: 'Portuguese' },
      { name: 'Racionais MC\'s', genre: 'Brazilian Hip-Hop', lane: 'national', languageLabel: 'Portuguese' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  ES: {
    countryCode: 'ES',
    countryName: 'Spain',
    nationalLanguage: 'Spanish',
    isEnglishPrimary: false,
    defaultSubRegionId: 'es-ct',
    subRegions: [
      {
        id: 'es-ct',
        label: 'Cataluña & Local',
        nativeLanguage: 'Catalan / Local',
        regionCodes: ['CT', 'VC', 'IB'],
        nativeArtists: [
          { name: 'ROSALÍA', genre: 'Flamenco Pop / Urbano', lane: 'native', languageLabel: 'Catalan / ES' },
          { name: 'Bad Gyal', genre: 'Dancehall / Catalan', lane: 'native', languageLabel: 'Catalan / ES' },
          { name: 'Mushkaa', genre: 'Catalan Urban', lane: 'native', languageLabel: 'Catalan' },
          { name: 'The Tyets', genre: 'Catalan Pop', lane: 'native', languageLabel: 'Catalan' },
          { name: 'Rigoberta Bandini', genre: 'Spanish Indie Pop', lane: 'native', languageLabel: 'Spanish' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Quevedo', genre: 'Spanish Urbano', lane: 'national', languageLabel: 'Spanish' },
      { name: 'C. Tangana', genre: 'Madrileño / Pop', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Aitana', genre: 'Spanish Pop', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Rels B', genre: 'Spanish R&B', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Morad', genre: 'Spanish Street Rap', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Saiko', genre: 'Reggaeton / Trap', lane: 'national', languageLabel: 'Spanish' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  MX: {
    countryCode: 'MX',
    countryName: 'Mexico',
    nationalLanguage: 'Spanish',
    isEnglishPrimary: false,
    defaultSubRegionId: 'mx-main',
    subRegions: [
      {
        id: 'mx-main',
        label: 'Música Mexicana & Urbano',
        nativeLanguage: 'Spanish',
        nativeArtists: [
          { name: 'Peso Pluma', genre: 'Corridos Tumbados', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Natanael Cano', genre: 'Corridos Tumbados', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Junior H', genre: 'Regional Mexicano', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Carín León', genre: 'Norteño / Pop', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Grupo Frontera', genre: 'Cumbia Norteña', lane: 'native', languageLabel: 'Spanish' },
          { name: 'Kenia OS', genre: 'Mexican Pop', lane: 'native', languageLabel: 'Spanish' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Bad Bunny', genre: 'Urbano Latino', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Karol G', genre: 'Reggaeton / Pop', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Luis Miguel', genre: 'Latin Ballad', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Zoé', genre: 'Mexican Alt Rock', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Natalia Lafourcade', genre: 'Indie Folk', lane: 'national', languageLabel: 'Spanish' },
      { name: 'Feid', genre: 'Reggaeton', lane: 'national', languageLabel: 'Spanish' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  DE: {
    countryCode: 'DE',
    countryName: 'Germany',
    nationalLanguage: 'German',
    isEnglishPrimary: false,
    defaultSubRegionId: 'de-main',
    subRegions: [
      {
        id: 'de-main',
        label: 'Deutschrap, Techno & Pop',
        nativeLanguage: 'German',
        nativeArtists: [
          { name: 'Apache 207', genre: 'German Pop / Rap', lane: 'native', languageLabel: 'German' },
          { name: 'RAF Camora', genre: 'Deutschrap', lane: 'native', languageLabel: 'German' },
          { name: 'Nina Chuba', genre: 'German Pop', lane: 'native', languageLabel: 'German' },
          { name: 'Luciano', genre: 'German Drill', lane: 'native', languageLabel: 'German' },
          { name: 'Ayliva', genre: 'German R&B', lane: 'native', languageLabel: 'German' },
          { name: 'Klangkuenstler', genre: 'Berlin Techno', lane: 'native', languageLabel: 'Electronic' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Rammstein', genre: 'Industrial Metal', lane: 'national', languageLabel: 'German' },
      { name: 'Bonez MC', genre: 'Deutschrap', lane: 'national', languageLabel: 'German' },
      { name: 'Cro', genre: 'German Indie / Rap', lane: 'national', languageLabel: 'German' },
      { name: 'Sido', genre: 'German Hip-Hop', lane: 'national', languageLabel: 'German' },
      { name: 'Paul Kalkbrenner', genre: 'Melodic Techno', lane: 'national', languageLabel: 'Electronic' },
      { name: 'Pashanim', genre: 'Berlin Rap', lane: 'national', languageLabel: 'German' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  FR: {
    countryCode: 'FR',
    countryName: 'France',
    nationalLanguage: 'French',
    isEnglishPrimary: false,
    defaultSubRegionId: 'fr-main',
    subRegions: [
      {
        id: 'fr-main',
        label: 'Rap Français & Électro',
        nativeLanguage: 'French',
        nativeArtists: [
          { name: 'Aya Nakamura', genre: 'Afro-Pop / French', lane: 'native', languageLabel: 'French' },
          { name: 'Ninho', genre: 'French Rap', lane: 'native', languageLabel: 'French' },
          { name: 'Jul', genre: 'Marseille Rap', lane: 'native', languageLabel: 'French' },
          { name: 'Angèle', genre: 'French Pop', lane: 'native', languageLabel: 'French' },
          { name: 'Daft Punk', genre: 'French House', lane: 'native', languageLabel: 'French / Global' },
          { name: 'Justice', genre: 'French Electro', lane: 'native', languageLabel: 'French' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Stromae', genre: 'Electro Chanson', lane: 'national', languageLabel: 'French' },
      { name: 'Indila', genre: 'French Pop', lane: 'national', languageLabel: 'French' },
      { name: 'Gims', genre: 'French Pop / Rap', lane: 'national', languageLabel: 'French' },
      { name: 'PNL', genre: 'Cloud Rap', lane: 'national', languageLabel: 'French' },
      { name: 'L\'Impératrice', genre: 'French Nu-Disco', lane: 'national', languageLabel: 'French' },
      { name: 'DJ Snake', genre: 'Electronic / Bass', lane: 'national', languageLabel: 'French' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  NG: {
    countryCode: 'NG',
    countryName: 'Nigeria',
    nationalLanguage: 'Afrobeats / Pidgin',
    isEnglishPrimary: false,
    defaultSubRegionId: 'ng-main',
    subRegions: [
      {
        id: 'ng-main',
        label: 'Afrobeats & Alte',
        nativeLanguage: 'Yoruba / Pidgin',
        nativeArtists: [
          { name: 'Burna Boy', genre: 'Afro-Fusion', lane: 'native', languageLabel: 'Nigerian' },
          { name: 'Wizkid', genre: 'Afrobeats', lane: 'native', languageLabel: 'Nigerian' },
          { name: 'Rema', genre: 'Afrorave / Afrobeats', lane: 'native', languageLabel: 'Nigerian' },
          { name: 'Asake', genre: 'Yoruba / Amapiano', lane: 'native', languageLabel: 'Yoruba' },
          { name: 'Tems', genre: 'Alt R&B / Afrobeats', lane: 'native', languageLabel: 'Nigerian' },
          { name: 'Ayra Starr', genre: 'Afropop', lane: 'native', languageLabel: 'Nigerian' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Davido', genre: 'Afrobeats', lane: 'national', languageLabel: 'Nigerian' },
      { name: 'Omah Lay', genre: 'Afro-Fusion', lane: 'national', languageLabel: 'Nigerian' },
      { name: 'Seyi Vibez', genre: 'Street Pop / Yoruba', lane: 'national', languageLabel: 'Yoruba' },
      { name: 'Kizz Daniel', genre: 'Afropop', lane: 'national', languageLabel: 'Nigerian' },
      { name: 'Odumodublvck', genre: 'Nigerian Hip-Hop', lane: 'national', languageLabel: 'Nigerian' },
      { name: 'Fireboy DML', genre: 'Afro-Life', lane: 'national', languageLabel: 'Nigerian' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  AE: {
    countryCode: 'AE',
    countryName: 'United Arab Emirates',
    nationalLanguage: 'Arabic',
    isEnglishPrimary: false,
    defaultSubRegionId: 'ae-main',
    subRegions: [
      {
        id: 'ae-main',
        label: 'Khaleeji & Arabic Pop',
        nativeLanguage: 'Arabic',
        nativeArtists: [
          { name: 'Hussain Al Jassmi', genre: 'Khaleeji / Arabic', lane: 'native', languageLabel: 'Arabic' },
          { name: 'Amr Diab', genre: 'Arabic Pop', lane: 'native', languageLabel: 'Arabic' },
          { name: 'Nancy Ajram', genre: 'Arabic Pop', lane: 'native', languageLabel: 'Arabic' },
          { name: 'Wegz', genre: 'Arabic Trap', lane: 'native', languageLabel: 'Arabic' },
          { name: 'Elissa', genre: 'Arabic Romantic', lane: 'native', languageLabel: 'Arabic' },
          { name: 'Balqees', genre: 'Khaleeji Pop', lane: 'native', languageLabel: 'Arabic' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Fairuz', genre: 'Arabic Classics', lane: 'national', languageLabel: 'Arabic' },
      { name: 'Tamer Hosny', genre: 'Arabic Pop', lane: 'national', languageLabel: 'Arabic' },
      { name: 'Cairokee', genre: 'Arabic Indie Rock', lane: 'national', languageLabel: 'Arabic' },
      { name: 'Diljit Dosanjh', genre: 'Punjabi / UAE Hit', lane: 'national', languageLabel: 'South Asian' },
      { name: 'Arijit Singh', genre: 'Bollywood / UAE Hit', lane: 'national', languageLabel: 'South Asian' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  },

  AU: {
    countryCode: 'AU',
    countryName: 'Australia',
    nationalLanguage: 'Australian',
    isEnglishPrimary: true,
    defaultSubRegionId: 'au-main',
    subRegions: [
      {
        id: 'au-main',
        label: 'Australian Indie & Electronic',
        nativeLanguage: 'Australian',
        nativeArtists: [
          { name: 'Tame Impala', genre: 'Psychedelic Rock', lane: 'native', languageLabel: 'Australian' },
          { name: 'RÜFÜS DU SOL', genre: 'Electronic / House', lane: 'native', languageLabel: 'Australian' },
          { name: 'Dom Dolla', genre: 'Tech House', lane: 'native', languageLabel: 'Australian' },
          { name: 'The Kid LAROI', genre: 'Pop / Rap', lane: 'native', languageLabel: 'Australian' },
          { name: 'Flume', genre: 'Future Bass', lane: 'native', languageLabel: 'Australian' },
          { name: 'Pond', genre: 'Psychedelic Indie', lane: 'native', languageLabel: 'Australian' }
        ]
      }
    ],
    nationalArtists: [
      { name: 'Troye Sivan', genre: 'Synth Pop', lane: 'national', languageLabel: 'Australian' },
      { name: 'Sia', genre: 'Pop', lane: 'national', languageLabel: 'Australian' },
      { name: 'Vance Joy', genre: 'Indie Folk', lane: 'national', languageLabel: 'Australian' },
      { name: 'Fisher', genre: 'House', lane: 'national', languageLabel: 'Australian' },
      { name: 'Empire of the Sun', genre: 'Synth Pop', lane: 'national', languageLabel: 'Australian' }
    ],
    englishArtists: GLOBAL_ENGLISH_ARTISTS
  }
};

/**
 * Related artists map covering both Regional (Hindi, Punjabi, Tamil, Telugu, Marathi, Bengali,
 * Japanese, Korean, Latin, UK, French, Afrobeats) and Global English artists so clicking any card
 * yields culturally matched "Suggested Based On Your Sound" recommendations.
 */
export const REGIONAL_RELATED_ARTISTS: Record<string, RegionalArtistEntry[]> = {
  'Arijit Singh': [
    { name: 'Pritam', genre: 'Bollywood', lane: 'national', languageLabel: 'Hindi' },
    { name: 'Atif Aslam', genre: 'Soul / Pop', lane: 'national', languageLabel: 'Hindi' },
    { name: 'Shreya Ghoshal', genre: 'Melody', lane: 'national', languageLabel: 'Hindi' },
    { name: 'Jubin Nautiyal', genre: 'Bollywood', lane: 'national', languageLabel: 'Hindi' }
  ],
  'Pritam': [
    { name: 'Vishal-Shekhar', genre: 'Bollywood', lane: 'national', languageLabel: 'Hindi' },
    { name: 'Arijit Singh', genre: 'Bollywood', lane: 'national', languageLabel: 'Hindi' },
    { name: 'Sachin-Jigar', genre: 'Bollywood', lane: 'national', languageLabel: 'Hindi' }
  ],
  'Diljit Dosanjh': [
    { name: 'Karan Aujla', genre: 'Punjabi Hip-Hop', lane: 'native', languageLabel: 'Punjabi' },
    { name: 'AP Dhillon', genre: 'Punjabi Synth', lane: 'native', languageLabel: 'Punjabi' },
    { name: 'Shubh', genre: 'Punjabi Trap', lane: 'native', languageLabel: 'Punjabi' }
  ],
  'Karan Aujla': [
    { name: 'Diljit Dosanjh', genre: 'Punjabi Pop', lane: 'native', languageLabel: 'Punjabi' },
    { name: 'Sidhu Moose Wala', genre: 'Punjabi Rap', lane: 'native', languageLabel: 'Punjabi' },
    { name: 'Talwiinder', genre: 'Alt Punjabi', lane: 'native', languageLabel: 'Punjabi' }
  ],
  'Anirudh Ravichander': [
    { name: 'Yuvan Shankar Raja', genre: 'Tamil Soundtrack', lane: 'native', languageLabel: 'Tamil' },
    { name: 'A. R. Rahman', genre: 'Score / Tamil', lane: 'native', languageLabel: 'Tamil' },
    { name: 'Sid Sriram', genre: 'Soul / Tamil', lane: 'native', languageLabel: 'Tamil' }
  ],
  'A. R. Rahman': [
    { name: 'Anirudh Ravichander', genre: 'Tamil / Electronic', lane: 'native', languageLabel: 'Tamil' },
    { name: 'Shreya Ghoshal', genre: 'Classical / Pop', lane: 'national', languageLabel: 'Hindi' },
    { name: 'Santhosh Narayanan', genre: 'Tamil Indie', lane: 'native', languageLabel: 'Tamil' }
  ],
  'Thaman S': [
    { name: 'Devi Sri Prasad', genre: 'Telugu Pop', lane: 'native', languageLabel: 'Telugu' },
    { name: 'Anirudh Ravichander', genre: 'Pan-India', lane: 'native', languageLabel: 'Telugu' },
    { name: 'Sid Sriram', genre: 'Telugu Melody', lane: 'native', languageLabel: 'Telugu' }
  ],
  'Ajay-Atul': [
    { name: 'Shreya Ghoshal', genre: 'Marathi / Classical', lane: 'native', languageLabel: 'Marathi' },
    { name: 'Avadhoot Gupte', genre: 'Marathi Pop', lane: 'native', languageLabel: 'Marathi' },
    { name: 'Arijit Singh', genre: 'Bollywood', lane: 'national', languageLabel: 'Hindi' }
  ],
  'Peter Cat Recording Co.': [
    { name: 'Anuv Jain', genre: 'Hindi Indie', lane: 'native', languageLabel: 'Hindi Indie' },
    { name: 'Prateek Kuhad', genre: 'Indie Folk', lane: 'native', languageLabel: 'Hindi Indie' },
    { name: 'Tame Impala', genre: 'Psychedelic Indie', lane: 'english', languageLabel: 'English' }
  ],
  'YOASOBI': [
    { name: 'Ado', genre: 'J-Rock', lane: 'native', languageLabel: 'Japanese' },
    { name: 'Kenshi Yonezu', genre: 'J-Pop', lane: 'native', languageLabel: 'Japanese' },
    { name: 'Official HIGE DANdism', genre: 'J-Pop', lane: 'national', languageLabel: 'Japanese' }
  ],
  'NewJeans': [
    { name: 'aespa', genre: 'K-Pop', lane: 'native', languageLabel: 'Korean' },
    { name: 'IU', genre: 'K-Pop', lane: 'native', languageLabel: 'Korean' },
    { name: 'PinkPantheress', genre: 'UK Garage', lane: 'english', languageLabel: 'English' }
  ],
  'Burna Boy': [
    { name: 'Wizkid', genre: 'Afrobeats', lane: 'native', languageLabel: 'Nigerian' },
    { name: 'Tems', genre: 'Alt R&B', lane: 'native', languageLabel: 'Nigerian' },
    { name: 'Rema', genre: 'Afrorave', lane: 'native', languageLabel: 'Nigerian' }
  ],
  'Bad Bunny': [
    { name: 'Feid', genre: 'Urbano Latino', lane: 'native', languageLabel: 'Spanish' },
    { name: 'Karol G', genre: 'Reggaeton', lane: 'native', languageLabel: 'Spanish' },
    { name: 'Rauw Alejandro', genre: 'Latin R&B', lane: 'native', languageLabel: 'Spanish' }
  ],
  'Tame Impala': [
    { name: 'Pond', genre: 'Psychedelic Rock', lane: 'english', languageLabel: 'English' },
    { name: 'MGMT', genre: 'Indie Pop', lane: 'english', languageLabel: 'English' },
    { name: 'Beach House', genre: 'Dream Pop', lane: 'english', languageLabel: 'English' },
    { name: 'Mac DeMarco', genre: 'Indie', lane: 'english', languageLabel: 'English' }
  ],
  'The Weeknd': [
    { name: 'Frank Ocean', genre: 'Neo-Soul', lane: 'english', languageLabel: 'English' },
    { name: 'Lana Del Rey', genre: 'Dream Pop', lane: 'english', languageLabel: 'English' },
    { name: 'Travis Scott', genre: 'Trap', lane: 'english', languageLabel: 'English' },
    { name: 'Daft Punk', genre: 'Electronic', lane: 'english', languageLabel: 'English' }
  ],
  'Drake': [
    { name: '21 Savage', genre: 'Hip-Hop', lane: 'english', languageLabel: 'English' },
    { name: 'Future', genre: 'Hip-Hop', lane: 'english', languageLabel: 'English' },
    { name: 'Travis Scott', genre: 'Trap', lane: 'english', languageLabel: 'English' },
    { name: 'PARTYNEXTDOOR', genre: 'R&B', lane: 'english', languageLabel: 'English' }
  ],
  'Taylor Swift': [
    { name: 'Sabrina Carpenter', genre: 'Pop', lane: 'english', languageLabel: 'English' },
    { name: 'Gracie Abrams', genre: 'Indie Pop', lane: 'english', languageLabel: 'English' },
    { name: 'Olivia Rodrigo', genre: 'Pop Rock', lane: 'english', languageLabel: 'English' }
  ],
  'Kendrick Lamar': [
    { name: 'J. Cole', genre: 'Hip-Hop', lane: 'english', languageLabel: 'English' },
    { name: 'Baby Keem', genre: 'Hip-Hop', lane: 'english', languageLabel: 'English' },
    { name: 'SZA', genre: 'R&B', lane: 'english', languageLabel: 'English' }
  ]
};
